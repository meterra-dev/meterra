import { execSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  http,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { gpuId, marketplaceId, meterraFactoryAbi, meterraVaultAbi, vaultsOf } from "@meterra/core";

export const ANVIL = [join(homedir(), ".foundry/bin/anvil"), "/usr/local/bin/anvil"].find((p) => existsSync(p)) ?? onPath("anvil");

function onPath(bin: string): string | undefined {
  try {
    return execSync(`command -v ${bin}`, { encoding: "utf8" }).trim() || undefined;
  } catch {
    return undefined;
  }
}
const OUT = join(__dirname, "../../../contracts/out");
export const chainReady = !!ANVIL && existsSync(join(OUT, "MeterraFactory.sol/MeterraFactory.json"));

export const KEYS = {
  owner: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  agent: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  payer: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
} as const satisfies Record<string, Hex>;

const artifact = (file: string, name: string) => {
  const j = JSON.parse(readFileSync(join(OUT, file, `${name}.json`), "utf8"));
  return { abi: j.abi as Abi, bytecode: j.bytecode.object as Hex };
};

export async function startChain() {
  const port = 19545 + Math.floor(Math.random() * 1000);
  const chain = defineChain({ id: 31337, name: "anvil", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [`http://127.0.0.1:${port}`] } } });
  const proc: ChildProcess = spawn(ANVIL!, ["--port", String(port), "--silent"], { stdio: "ignore" });
  const client = createPublicClient({ chain, transport: http() });
  for (let i = 0; i < 60; i++) {
    try {
      await client.getChainId();
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const owner = createWalletClient({ chain, transport: http(), account: privateKeyToAccount(KEYS.owner) });
  const agent = createWalletClient({ chain, transport: http(), account: privateKeyToAccount(KEYS.agent) });
  const payer = createWalletClient({ chain, transport: http(), account: privateKeyToAccount(KEYS.payer) });
  const w = async (hash: Promise<Hex>) => client.waitForTransactionReceipt({ hash: await hash });

  const mock = artifact("MockUSDG.sol", "MockUSDG");
  const usdg = (await w(owner.deployContract({ abi: mock.abi, bytecode: mock.bytecode }))).contractAddress!;
  const fac = artifact("MeterraFactory.sol", "MeterraFactory");
  const factory = (await w(owner.deployContract({ abi: fac.abi, bytecode: fac.bytecode, args: [usdg, owner.account.address, owner.account.address, owner.account.address, 100] }))).contractAddress!;
  await w(owner.writeContract({ address: factory, abi: meterraFactoryAbi, functionName: "createVault", args: [owner.account.address] }));
  const vault = (await vaultsOf(client, factory, owner.account.address))[0]!;
  await w(owner.writeContract({ address: usdg, abi: mock.abi, functionName: "mint", args: [owner.account.address, 1_000_000_000n] }));
  await w(owner.writeContract({ address: usdg, abi: mock.abi, functionName: "approve", args: [vault, 2n ** 255n] }));
  await w(owner.writeContract({ address: vault, abi: meterraVaultAbi, functionName: "deposit", args: [300_000_000n] }));

  const setup = async (destinations: [Address, "tensorgrid" | "latens" | "idlex"][], gpus: string[] = ["RTX 4090", "H100", "JOB"]) => {
    const calls = [
      encodeFunctionData({ abi: meterraVaultAbi, functionName: "setPolicy", args: [{ maxGpuHourlyRate: 3_000_000n, maxPerJob: 20_000_000n, dailyLimit: 60_000_000n, maxJobsPerAgent: 3 }] }),
      encodeFunctionData({ abi: meterraVaultAbi, functionName: "setMarketplaces", args: [[marketplaceId("tensorgrid"), marketplaceId("latens"), marketplaceId("idlex")], true] }),
      encodeFunctionData({ abi: meterraVaultAbi, functionName: "setGpus", args: [gpus.map((g) => gpuId(g)), true] }),
      encodeFunctionData({ abi: meterraVaultAbi, functionName: "setDestinationDelay", args: [0n] }),
      ...destinations.map(([a, m]) => encodeFunctionData({ abi: meterraVaultAbi, functionName: "proposeDestination", args: [a, marketplaceId(m)] })),
      encodeFunctionData({ abi: meterraVaultAbi, functionName: "setDestinationDelay", args: [86_400n] }),
      encodeFunctionData({ abi: meterraVaultAbi, functionName: "setAgent", args: [agent.account.address, true, 50_000_000n] }),
    ];
    await w(owner.writeContract({ address: vault, abi: meterraVaultAbi, functionName: "multicall", args: [calls] }));
  };
  const balanceOf = (who: Address) =>
    client.readContract({ address: usdg, abi: mock.abi, functionName: "balanceOf", args: [who] }) as Promise<bigint>;
  return { chain, client, owner, agent, payer, usdg, factory, vault, setup, balanceOf, w, stop: () => proc.kill() };
}

// ---------------------------------------------------------------------------------------------------

interface Call {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}
type Out = { status?: number; json?: unknown };
export type Route = (call: Call) => Out | Promise<Out>;

/** A fake fetch that routes by "METHOD /path" and records every call. */
export function fakeFetch(routes: Record<string, Route | Route[]>) {
  const calls: Call[] = [];
  const counters: Record<string, number> = {};
  const fetch = async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const call = { method, url, headers, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const key = `${method} ${url.hostname}${url.pathname}`;
    const route = routes[key];
    if (!route) return new Response(JSON.stringify({ error: "not_found", key }), { status: 404 });
    const i = (counters[key] = (counters[key] ?? -1) + 1);
    const handler = Array.isArray(route) ? route[Math.min(i, route.length - 1)]! : route;
    const out = await handler(call);
    return new Response(out.json === undefined ? "" : JSON.stringify(out.json), { status: out.status ?? 200 });
  };
  return { fetch, calls };
}
