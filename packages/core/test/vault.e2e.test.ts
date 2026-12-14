/**
 * End-to-end: deploys the real contracts on a local anvil chain and drives them through the same
 * TypeScript code agents and the dashboard use. Skipped when anvil or the Foundry build is missing.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  keccak256,
  toBytes,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  checkPurchase,
  closeJob,
  gpuCatalog,
  gpuId,
  RECOMMENDED_POLICY,
  recommendedSetup,
  setupArgs,
  marketplaceId,
  meterraFactoryAbi,
  meterraVaultAbi,
  openJob,
  policyStateFor,
  readJob,
  readJobs,
  readVault,
  vaultPayer,
  vaultsOf,
  buildReceipt,
  receiptHash,
  verifyReceipt,
} from "../src/index";

const ANVIL = [join(homedir(), ".foundry/bin/anvil"), "/usr/local/bin/anvil"].find((p) => existsSync(p)) ?? onPath("anvil");

function onPath(bin: string): string | undefined {
  try {
    return execSync(`command -v ${bin}`, { encoding: "utf8" }).trim() || undefined;
  } catch {
    return undefined;
  }
}
const OUT = join(__dirname, "../../../contracts/out");
const ready = !!ANVIL && existsSync(join(OUT, "MeterraFactory.sol/MeterraFactory.json"));

// anvil's well-known development keys.
const KEYS = {
  owner: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  agent: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  other: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
} as const;

const PORT = 18545 + Math.floor(Math.random() * 1000);
const chain = defineChain({ id: 31337, name: "anvil", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [`http://127.0.0.1:${PORT}`] } } });

const artifact = (file: string, name: string) => {
  const j = JSON.parse(readFileSync(join(OUT, file, `${name}.json`), "utf8"));
  return { abi: j.abi as Abi, bytecode: j.bytecode.object as Hex };
};

describe.skipIf(!ready)("vault end to end on anvil", () => {
  let anvil: ChildProcess;
  const client = createPublicClient({ chain, transport: http() });
  const owner = createWalletClient({ chain, transport: http(), account: privateKeyToAccount(KEYS.owner) });
  const agent = createWalletClient({ chain, transport: http(), account: privateKeyToAccount(KEYS.agent) });
  const other = privateKeyToAccount(KEYS.other);
  const tgPayTo = getAddress("0x787b00000000000000000000000000000000ab51");
  let usdg: Address;
  let factory: Address;
  let vault: Address;

  beforeAll(async () => {
    anvil = spawn(ANVIL!, ["--port", String(PORT), "--silent"], { stdio: "ignore" });
    for (let i = 0; i < 50; i++) {
      try {
        await client.getChainId();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    const mock = artifact("MockUSDG.sol", "MockUSDG");
    const usdgTx = await owner.deployContract({ abi: mock.abi, bytecode: mock.bytecode });
    usdg = (await client.waitForTransactionReceipt({ hash: usdgTx })).contractAddress!;
    const fac = artifact("MeterraFactory.sol", "MeterraFactory");
    const facTx = await owner.deployContract({ abi: fac.abi, bytecode: fac.bytecode, args: [usdg, owner.account.address, owner.account.address, owner.account.address, 100] });
    factory = (await client.waitForTransactionReceipt({ hash: facTx })).contractAddress!;

    const createTx = await owner.writeContract({ address: factory, abi: meterraFactoryAbi, functionName: "createVault", args: [owner.account.address] });
    await client.waitForTransactionReceipt({ hash: createTx });
    vault = (await vaultsOf(client, factory, owner.account.address))[0]!;

    const erc20 = mock.abi;
    const w = async (hash: Promise<Hex>) => client.waitForTransactionReceipt({ hash: await hash });
    await w(owner.writeContract({ address: usdg, abi: erc20, functionName: "mint", args: [owner.account.address, 1_000_000_000n] }));
    await w(owner.writeContract({ address: usdg, abi: erc20, functionName: "approve", args: [vault, 2n ** 255n] }));
    await w(owner.writeContract({ address: vault, abi: meterraVaultAbi, functionName: "deposit", args: [500_000_000n] }));
    // First setup in one owner transaction, as the dashboard does it.
    const { encodeFunctionData } = await import("viem");
    const calls = [
      encodeFunctionData({ abi: meterraVaultAbi, functionName: "setPolicy", args: [{ maxGpuHourlyRate: 4_000_000n, maxPerJob: 50_000_000n, dailyLimit: 100_000_000n, maxJobsPerAgent: 2 }] }),
      encodeFunctionData({ abi: meterraVaultAbi, functionName: "setMarketplaces", args: [[marketplaceId("tensorgrid"), marketplaceId("latens")], true] }),
      encodeFunctionData({ abi: meterraVaultAbi, functionName: "setGpus", args: [[gpuId("H100"), gpuId("A100")], true] }),
      encodeFunctionData({ abi: meterraVaultAbi, functionName: "setDestinationDelay", args: [0n] }),
      encodeFunctionData({ abi: meterraVaultAbi, functionName: "proposeDestination", args: [tgPayTo, marketplaceId("tensorgrid")] }),
      encodeFunctionData({ abi: meterraVaultAbi, functionName: "setDestinationDelay", args: [86_400n] }),
      encodeFunctionData({ abi: meterraVaultAbi, functionName: "setAgent", args: [agent.account.address, true, 80_000_000n] }),
    ];
    await w(owner.writeContract({ address: vault, abi: meterraVaultAbi, functionName: "multicall", args: [calls] }));
  }, 30_000);

  afterAll(() => {
    anvil?.kill();
  });

  it("creates a vault that is ready once funded, with the recommended setup", async () => {
    const setup = recommendedSetup(3600);
    const tx = await owner.writeContract({ address: factory, abi: meterraFactoryAbi, functionName: "createVaultWithSetup", args: [setupArgs(setup)] });
    await client.waitForTransactionReceipt({ hash: tx });
    const vaults = await vaultsOf(client, factory, owner.account.address);
    const ready = await readVault(client, vaults[vaults.length - 1]!);
    expect(ready.policy).toEqual(RECOMMENDED_POLICY);
    expect(ready.dayOffset).toBe(3600);
    expect(ready.marketplaces.map((m) => m.slug).sort()).toEqual(["idlex", "latens", "tensorgrid"]);
    expect(ready.gpus.length).toBe(gpuCatalog().length);
    expect(ready.destinationDelay).toBe(0);
  });

  it("reads the configured vault", async () => {
    const s = await readVault(client, vault);
    expect(s.owner).toBe(owner.account.address);
    expect(s.balance).toBe(500_000_000n);
    expect(s.available).toBe(500_000_000n);
    expect(s.policy).toEqual({ maxGpuHourlyRate: 4_000_000n, maxPerJob: 50_000_000n, dailyLimit: 100_000_000n, maxJobsPerAgent: 2 });
    expect(s.destinationDelay).toBe(86_400);
    expect(s.marketplaces.map((m) => m.slug)).toEqual(["tensorgrid", "latens"]);
    expect(s.gpus.map((g) => g.key)).toEqual(["H100", "A100"]);
    expect(s.destinations).toEqual([expect.objectContaining({ address: tgPayTo, marketplace: "tensorgrid", active: true })]);
    expect(s.agents).toEqual([{ address: agent.account.address, active: true, allowance: 80_000_000n, openJobs: 0 }]);
  });

  it("agrees with the contract on what is allowed", async () => {
    const s = policyStateFor(await readVault(client, vault), agent.account.address);
    const bad = checkPurchase(s, { marketplace: "tensorgrid", gpu: "H100", hourlyRate: 5_000_000n, amount: 10_000_000n, destination: tgPayTo });
    expect(bad.violations.map((v) => v.code)).toEqual(["HourlyRateTooHigh"]);
    await expect(
      openJob(agent, client, vault, { marketplace: "tensorgrid", gpu: "H100", destination: tgPayTo, hourlyRate: 5_000_000n, maxAmount: 10_000_000n, quoteRef: keccak256(toBytes("q0")) }),
    ).rejects.toThrow(/HourlyRateTooHigh/);
    const good = checkPurchase(s, { marketplace: "tensorgrid", gpu: "H100", hourlyRate: 2_000_000n, amount: 10_000_000n, destination: tgPayTo });
    expect(good.allowed).toBe(true);
  });

  it("opens, pays and closes a job, and the receipt matches the chain", async () => {
    const quoteRef = keccak256(toBytes("quote-1"));
    const { jobId } = await openJob(agent, client, vault, { marketplace: "tensorgrid", gpu: "H100", destination: tgPayTo, hourlyRate: 2_000_000n, maxAmount: 10_000_000n, quoteRef });
    expect(jobId).toBe(1n);
    const payer = vaultPayer(agent, client, vault, { id: jobId, destination: tgPayTo });
    await payer.transfer(tgPayTo, 3_000_000n);
    await expect(payer.transfer(other.address, 1n)).rejects.toThrow(/not this job's approved destination/);

    const usdgBalance = await client.readContract({ address: usdg, abi: [{ type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] }], functionName: "balanceOf", args: [tgPayTo] });
    expect(usdgBalance).toBe(3_000_000n);

    const opened = await readJob(client, vault, jobId);
    const receipt = buildReceipt({
      vault,
      jobId,
      agent: agent.account.address,
      marketplace: "tensorgrid",
      gpu: "H100",
      quoteRef,
      hourlyRate: opened.hourlyRate,
      committed: opened.maxAmount,
      paid: opened.paid,
      state: "COMPLETED",
      openedAt: new Date(opened.openedAt * 1000).toISOString(),
    });
    await closeJob(agent, client, vault, jobId, 5400, receiptHash(receipt));
    const closed = await readJob(client, vault, jobId);
    expect(closed).toMatchObject({ status: "Closed", paid: 3_000_000n, deliveredSeconds: 5400, marketplace: "tensorgrid", gpu: "H100" });
    expect(verifyReceipt(receipt, closed.evidence)).toBe(true);

    const s = await readVault(client, vault);
    expect(s.committed).toBe(0n);
    expect(s.balance).toBe(497_000_000n);
    expect(s.agents[0]!.allowance).toBe(77_000_000n);
    expect(s.spentToday).toBe(3_000_000n);
    expect((await readJobs(client, vault)).map((j) => j.id)).toEqual([1n]);
  });

  it("signs a marketplace sign-in message for ERC-1271", async () => {
    const { jobId } = await openJob(agent, client, vault, { marketplace: "tensorgrid", gpu: "A100", destination: tgPayTo, hourlyRate: 1_000_000n, maxAmount: 1_000_000n, quoteRef: keccak256(toBytes("q2")) });
    const payer = vaultPayer(agent, client, vault, { id: jobId, destination: tgPayTo });
    const message = "tensorgrid.run wants you to sign in with your Ethereum account";
    const signature = await payer.signMessage(message);
    expect(await client.verifyMessage({ address: vault, message, signature })).toBe(true);
    expect(await client.verifyMessage({ address: vault, message: "something else", signature })).toBe(false);
    await closeJob(owner, client, vault, jobId, 0, `0x${"00".repeat(32)}`);
  });

  it("stops everything new while frozen, and lets the owner recover", async () => {
    const w = async (hash: Promise<Hex>) => client.waitForTransactionReceipt({ hash: await hash });
    const { jobId } = await openJob(agent, client, vault, { marketplace: "tensorgrid", gpu: "H100", destination: tgPayTo, hourlyRate: 1_000_000n, maxAmount: 5_000_000n, quoteRef: keccak256(toBytes("q3")) });
    await w(owner.writeContract({ address: vault, abi: meterraVaultAbi, functionName: "freeze" }));
    await expect(vaultPayer(agent, client, vault, { id: jobId, destination: tgPayTo }).transfer(tgPayTo, 1n)).rejects.toThrow(/IsFrozen/);
    await closeJob(owner, client, vault, jobId, 0, `0x${"00".repeat(32)}`);
    const s = await readVault(client, vault);
    expect(s.frozen).toBe(true);
    expect(s.committed).toBe(0n);
    await w(owner.writeContract({ address: vault, abi: meterraVaultAbi, functionName: "withdraw", args: [owner.account.address, s.available] }));
    expect((await readVault(client, vault)).balance).toBe(0n);
  });
});
