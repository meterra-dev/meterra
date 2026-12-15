/**
 * The agent sets itself up: it signs the vault in to TensorGrid, finds an SSH key, derives its payment
 * wallet, and hands the owner a one-step approval link instead of a manual task. Real contracts on anvil;
 * marketplace answers simulated from their documented formats.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encodeFunctionData, getAddress } from "viem";
import { marketplaceId, meterraVaultAbi, parseApprovals, payerAddressFor } from "@meterra/core";
import { MeterraService } from "../src/service";
import { MemoryStore } from "../src/store";
import { MemoryLocalState } from "../src/local";
import { KEYS, chainReady, fakeFetch, startChain } from "./helpers";

const DEPOSIT = getAddress("0x7777777777777777777777777777777777777777");
const TREASURY = getAddress("0x8888888888888888888888888888888888888888");
const USDG_MAINNET = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const DASHBOARD = "https://dash.example/app";

describe.skipIf(!chainReady)("agent setup without manual steps", () => {
  let env: Awaited<ReturnType<typeof startChain>>;

  function makeService(local = new MemoryLocalState()) {
    const { fetch, calls } = fakeFetch({
      "GET api.tensorgrid.run/api/v1/gpu/offers": () => ({
        json: { offers: [{ gpu: "RTX 4090", gpu_name: "RTX 4090", instance_type: "gpu_1x_4090", cloud: "lambda", region: "us-east", num_gpus: 1, our_usdc_per_hour: 0.5, rentable: true }] },
      }),
      "POST api.tensorgrid.run/api/v1/gpu/quote": () => ({ json: { amount: "500000", quote_id: "tq_1" } }),
      "POST api.tensorgrid.run/api/v1/auth/nonce": () => ({ json: { nonce: "n1", message: "Sign in to TensorGrid: n1" } }),
      "POST api.tensorgrid.run/api/v1/auth/verify": () => ({ json: { token: "session" } }),
      "POST api.tensorgrid.run/api/v1/account/keys": () => ({ json: { key: "tgk_made_by_agent" } }),
      "GET api.tensorgrid.run/api/v1/account": () => ({ json: { deposit: { pay_to: DEPOSIT }, credits: { available_units: "0" } } }),
      "GET latens.trade/api/v1/agent/offers": () => ({
        json: { data: [{ id: "vast-1", provider: "vast", gpu_model: "RTX 4090", gpu_count: 1, vram_per_gpu_gb: 24, hourly_price_usd: 0.5, price_per_gpu_usd: 0.5, region: "US", availability_status: "available", crypto_rentable: true }] },
      }),
      "POST latens.trade/api/v1/agent/execute": () => ({
        status: 402,
        json: { quote: { id: "lq_1", hourlyPriceUsd: 0.5, totalUsd: 0.5, paymentAsset: "USDG", paymentAmountRaw: "500000", treasuryWallet: TREASURY, quoteExpiresAt: new Date(Date.now() + 600_000).toISOString() } },
      }),
      "GET www.idlex.network/api/network/rentals/nodes": () => ({ json: { nodes: [] } }),
      "POST www.idlex.network/api/network/x402/jobs": () => ({
        status: 402,
        json: { accepts: [{ scheme: "exact", network: "eip155:4663", maxAmountRequired: "4000", asset: USDG_MAINNET, payTo: TREASURY }] },
      }),
    });
    const service = new MeterraService({
      publicClient: env.client as never,
      agentWallet: env.agent as never,
      // The agent key alone: the payment wallet is derived from it.
      agentKey: KEYS.agent,
      vault: env.vault,
      store: new MemoryStore(),
      fetch: fetch as never,
      local,
      dashboardUrl: DASHBOARD,
    });
    return { service, calls, local };
  }

  beforeAll(async () => {
    env = await startChain();
    await env.setup([]);
    // New vaults pay approved addresses at once.
    await env.w(env.owner.writeContract({ address: env.vault, abi: meterraVaultAbi, functionName: "setDestinationDelay", args: [0n] }));
  }, 30_000);

  afterAll(() => env?.stop());

  it("signs the vault in to TensorGrid by itself and asks the owner to approve the deposit address", async () => {
    const { service, calls, local } = makeService();
    const error = await service.rent({ offerId: "tensorgrid:lambda:gpu_1x_4090:us-east", durationMinutes: 60 }).catch((e) => e);
    expect(error).toMatchObject({ code: "approval_needed" });
    expect(local.tensorgridKey()).toBe("tgk_made_by_agent");
    const url = new URL(error.details.approve_url);
    expect(url.origin + url.pathname).toBe(DASHBOARD);
    expect(url.searchParams.get("vault")).toBe(env.vault);
    expect(parseApprovals(url.searchParams.get("approve"))).toEqual([{ address: DEPOSIT, marketplace: "tensorgrid" }]);
    expect(error.hint).toContain(error.details.approve_url);
    // The SSH key Meterra made was the one sent with the quote.
    const quote = calls.find((c) => c.url.pathname === "/api/v1/gpu/quote");
    expect((quote?.body as { ssh_public_key: string }).ssh_public_key).toBe(local.sshKey().publicKey);
    expect(local.sshKey().publicKey).toMatch(/^ssh-ed25519 \S+ meterra$/);
  });

  it("reuses a saved TensorGrid key instead of signing in again", async () => {
    const local = new MemoryLocalState();
    local.saveTensorgridKey("tgk_saved");
    const { service, calls } = makeService(local);
    await service.rent({ offerId: "tensorgrid:lambda:gpu_1x_4090:us-east", durationMinutes: 60 }).catch(() => undefined);
    expect(calls.some((c) => c.url.pathname === "/api/v1/auth/nonce")).toBe(false);
    expect(calls.find((c) => c.url.pathname === "/api/v1/account")?.headers.authorization).toBe("Bearer tgk_saved");
  });

  it("asks the owner to approve Latens' treasury with a link, and nothing is committed", async () => {
    const { service } = makeService();
    const before = await env.client.readContract({ address: env.vault, abi: meterraVaultAbi, functionName: "committed" });
    const error = await service.rent({ offerId: "latens:vast-1", durationMinutes: 60 }).catch((e) => e);
    expect(error).toMatchObject({ code: "approval_needed" });
    expect(parseApprovals(new URL(error.details.approve_url).searchParams.get("approve"))).toEqual([{ address: TREASURY, marketplace: "latens" }]);
    expect(await env.client.readContract({ address: env.vault, abi: meterraVaultAbi, functionName: "committed" })).toBe(before);
  });

  it("derives the payment wallet from the agent key and asks for it to be approved for idlex jobs", async () => {
    const { service } = makeService();
    const error = await service.runJob({ marketplace: "idlex", kind: "text", model: "qwen2.5-3b", prompt: "hi", maxPriceUsdg: 5000n }).catch((e) => e);
    expect(error).toMatchObject({ code: "approval_needed" });
    expect(parseApprovals(new URL(error.details.approve_url).searchParams.get("approve"))).toEqual([
      { address: payerAddressFor(KEYS.agent), marketplace: "idlex", payer: true },
    ]);
  });

  it("lists what still needs approval, and nothing once the owner approved it", async () => {
    const local = new MemoryLocalState();
    local.saveTensorgridKey("tgk_saved");
    const { service } = makeService(local);
    const before = await service.setupLinks();
    expect(before?.approvals.map((a) => [a.marketplace, a.active])).toEqual([
      ["idlex", false],
      ["tensorgrid", false],
    ]);
    expect(parseApprovals(new URL(before!.approve_url!).searchParams.get("approve"))).toHaveLength(2);

    // What the dashboard sends for that link: one multicall of proposeDestination.
    const calls = parseApprovals(new URL(before!.approve_url!).searchParams.get("approve")).map((r) =>
      encodeFunctionData({ abi: meterraVaultAbi, functionName: "proposeDestination", args: [r.address, marketplaceId(r.marketplace)] }),
    );
    await env.w(env.owner.writeContract({ address: env.vault, abi: meterraVaultAbi, functionName: "multicall", args: [calls] }));

    const after = await service.setupLinks();
    expect(after?.approvals.every((a) => a.active)).toBe(true);
    expect(after?.approve_url).toBeNull();
  });
});
