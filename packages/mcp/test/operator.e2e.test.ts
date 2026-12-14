/**
 * Operator tools on the real contracts (anvil): deploying a factory, settling a closed job and taking
 * the fee, and publishing the source to a (simulated) Blockscout explorer.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWalletClient, getAddress, http, keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { closeJob, meterraFactoryAbi, openJob, payJob, readJob } from "@meterra/core";
import { COMPILER_VERSION, FACTORY_CONTRACT_NAME, constructorArgs, deployFactory, preflightDeploy, settleAll, verificationInput, verifyOnBlockscout } from "../src/operator";
import { KEYS, chainReady, startChain } from "./helpers";

const TG_DEST = getAddress("0x787b000000000000000000000000000000005b51");
const DAY = 86_400;

describe.skipIf(!chainReady)("operator tools", () => {
  let env: Awaited<ReturnType<typeof startChain>>;

  beforeAll(async () => {
    env = await startChain();
    await env.setup([[TG_DEST, "tensorgrid"]]);
  }, 30_000);
  afterAll(() => env?.stop());

  it("deploys a factory and reads every setting back", async () => {
    const input = { usdg: env.usdg, admin: env.owner.account.address, settler: env.payer.account.address, feeCollector: env.agent.account.address, feeBps: 100 };
    const pre = await preflightDeploy(env.client as never, env.owner.account.address, input);
    expect(pre.gas).toBeGreaterThan(1_000_000n);
    const out = await deployFactory(env.owner as never, env.client as never, input);
    expect(out.settings.settler).toBe(getAddress(env.payer.account.address));
    expect(out.settings.feeBps).toBe(100);
    expect(await env.client.readContract({ address: out.factory, abi: meterraFactoryAbi, functionName: "vaultCount" })).toBe(0n);
  });

  it("refuses to deploy against a network without USDG, or with a fee above 1%", async () => {
    const base = { usdg: env.usdg, admin: env.owner.account.address, settler: env.owner.account.address, feeCollector: env.owner.account.address };
    await expect(preflightDeploy(env.client as never, env.owner.account.address, { ...base, usdg: TG_DEST, feeBps: 100 })).rejects.toThrow(/no USDG contract/);
    await expect(preflightDeploy(env.client as never, env.owner.account.address, { ...base, feeBps: 101 })).rejects.toThrow(/0 to 100/);
  });

  it("settles a closed job after the waiting period and takes 1% of what was delivered", async () => {
    const { jobId } = await openJob(env.agent as never, env.client as never, env.vault, {
      marketplace: "tensorgrid",
      gpu: "H100",
      destination: TG_DEST,
      hourlyRate: 2_190_000n,
      maxAmount: 6_600_000n,
      quoteRef: keccak256(toBytes("quote-1")),
    });
    await env.w(payJob(env.agent as never, env.client as never, env.vault, jobId, 3_000_000n));
    // Let 4925 seconds pass on chain so the reported time is within how long the job was open.
    await env.client.request({ method: "evm_increaseTime" as never, params: [4925] as never });
    await env.client.request({ method: "evm_mine" as never, params: [] as never });
    await env.w(closeJob(env.agent as never, env.client as never, env.vault, jobId, 4925, keccak256(toBytes("receipt-1"))));
    const closed = await readJob(env.client as never, env.vault, jobId);

    // Too early: nothing to do.
    const early = await settleAll({ client: env.client as never, wallet: env.owner as never, factory: env.factory, nowSeconds: closed.closedAt + 60 });
    expect(early.settled).toHaveLength(0);
    expect(early.waiting).toBe(1);

    // A dry run reports and sends nothing.
    const dry = await settleAll({ client: env.client as never, factory: env.factory, nowSeconds: closed.closedAt + DAY, dryRun: true });
    expect(dry.settled).toHaveLength(1);
    expect((await readJob(env.client as never, env.vault, jobId)).status).toBe("Closed");

    // A key that is not the settler is refused before anything is sent.
    const stranger = createWalletClient({ chain: env.chain, transport: http(), account: privateKeyToAccount(KEYS.payer as `0x${string}`) });
    await expect(settleAll({ client: env.client as never, wallet: stranger as never, factory: env.factory, nowSeconds: closed.closedAt + DAY })).rejects.toThrow(/Only the settler/);

    const collectorBefore = await env.balanceOf(env.owner.account.address);
    const vaultBefore = await env.balanceOf(env.vault);
    const run = await settleAll({ client: env.client as never, wallet: env.owner as never, factory: env.factory, nowSeconds: closed.closedAt + DAY });
    expect(run.failed).toEqual([]);
    expect(run.settled).toHaveLength(1);
    const settled = await readJob(env.client as never, env.vault, jobId);
    expect(settled.status).toBe("Settled");
    expect(settled.deliveredValue).toBe(2_996_042n); // 4925 s at 2.19 an hour, under the 3.00 paid
    expect(settled.fee).toBe(29_960n);
    expect(settled.evidence).toBe(keccak256(toBytes("receipt-1"))); // the agent's receipt hash is kept
    expect(await env.balanceOf(env.owner.account.address)).toBe(collectorBefore + 29_960n);
    expect(await env.balanceOf(env.vault)).toBe(vaultBefore - 29_960n);

    // Running again finds nothing new.
    const again = await settleAll({ client: env.client as never, wallet: env.owner as never, factory: env.factory, nowSeconds: closed.closedAt + 2 * DAY });
    expect(again.settled).toHaveLength(0);
  });
});

describe("source verification", () => {
  it("ships compiler input that matches the contract sources in this repo", () => {
    const input = JSON.parse(verificationInput()) as { sources: Record<string, { content: string }>; settings: { optimizer: { runs: number }; evmVersion: string } };
    for (const file of ["src/MeterraFactory.sol", "src/MeterraVault.sol", "src/interfaces/IMeterraFactory.sol"]) {
      const onDisk = readFileSync(new URL(`../../../contracts/${file}`, import.meta.url), "utf8");
      expect(input.sources[file]?.content, `${file} changed: run npm run verify-input -w meterra`).toBe(onDisk);
    }
    expect(input.settings.optimizer.runs).toBe(500);
    expect(input.settings.evmVersion).toBe("cancun");
  });

  it("submits standard JSON input to Blockscout and waits for the result", async () => {
    const seen: { url: string; body?: string }[] = [];
    let polls = 0;
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      seen.push({ url, body: init?.body?.toString() });
      if (init?.method === "POST") return new Response(JSON.stringify({ status: "1", message: "OK", result: "guid-123" }));
      polls++;
      return new Response(JSON.stringify(polls < 2 ? { status: "0", result: "Pending in queue" } : { status: "1", result: "Pass - Verified" }));
    }) as typeof fetch;
    const args = constructorArgs({ usdg: TG_DEST, admin: TG_DEST, settler: TG_DEST, feeCollector: TG_DEST, feeBps: 100 });
    const out = await verifyOnBlockscout({ explorer: "https://robinhoodchain.blockscout.com", address: TG_DEST, constructorArgs: args, fetch: fakeFetch, pollMs: 1 });
    expect(out.ok).toBe(true);
    const form = new URLSearchParams(seen[0]!.body);
    expect(seen[0]!.url).toBe("https://robinhoodchain.blockscout.com/api");
    expect(form.get("codeformat")).toBe("solidity-standard-json-input");
    expect(form.get("contractname")).toBe(FACTORY_CONTRACT_NAME);
    expect(form.get("compilerversion")).toBe(COMPILER_VERSION);
    expect(form.get("constructorArguements")).toBe(args.slice(2));
    expect(seen[1]!.url).toContain("checkverifystatus&guid=guid-123");
  });

  it("reports an explorer refusal without throwing", async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({ status: "0", result: "Unable to locate contract" }))) as unknown as typeof fetch;
    const out = await verifyOnBlockscout({ explorer: "https://x", address: TG_DEST, constructorArgs: "0x", fetch: fakeFetch, pollMs: 1 });
    expect(out).toEqual({ ok: false, message: "The explorer did not accept the source: Unable to locate contract" });
  });
});
