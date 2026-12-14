/**
 * The full agent flow through MeterraService, on the real contracts (anvil), with the marketplaces'
 * HTTP answers simulated from their documented formats.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getAddress, type Address } from "viem";
import { buildTransferAuthorization, readJob, readVault } from "@meterra/core";
import { MeterraService, ServiceError } from "../src/service.js";
import { MemoryStore } from "../src/store.js";
import { TOOLS, callTool } from "../src/tools.js";
import { chainReady, fakeFetch, startChain } from "./helpers.js";

const LATENS_TREASURY = getAddress("0x1234567890abcdef1234567890abcdef12345678");
const IDLEX_HOLDER_VAULT = getAddress("0xabcdefabcdefabcdefabcdefabcdefabcdefabcd");
const USDG_MAINNET = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";

describe.skipIf(!chainReady)("MeterraService end to end", () => {
  let env: Awaited<ReturnType<typeof startChain>>;
  let rentalState = "provisioning";
  let jobState = "queued";

  const latensOffer = {
    id: "vast-777",
    provider: "vast",
    gpu_model: "RTX 4090",
    gpu_raw_name: "NVIDIA GeForce RTX 4090",
    gpu_count: 1,
    vram_per_gpu_gb: 24,
    hourly_price_usd: 0.5,
    price_per_gpu_usd: 0.5,
    region: "US",
    availability_status: "available",
    crypto_rentable: true,
  };

  function makeService(payerKey = false) {
    const startedAt = new Date(Date.now() - 50 * 60_000).toISOString();
    const { fetch, calls } = fakeFetch({
      "GET latens.trade/api/v1/agent/offers": () => ({ json: { data: [latensOffer, { ...latensOffer, id: "vast-pricey", hourly_price_usd: 9, price_per_gpu_usd: 9 }] } }),
      "POST latens.trade/api/v1/agent/execute": (c) =>
        c.headers["x-payment"]
          ? { json: { settled: true, rental: { id: "lr_42" }, credentials: { rentalAccessToken: "lat_secret_token" } } }
          : { status: 402, json: { quote: { id: "lq_9", hourlyPriceUsd: 0.5, totalUsd: 1, paymentAsset: "USDG", paymentAmountRaw: "1000000", treasuryWallet: LATENS_TREASURY, quoteExpiresAt: new Date(Date.now() + 600_000).toISOString() } } },
      "GET latens.trade/api/v1/agent/rentals/lr_42": () => ({ json: { rental: { status: rentalState, sshHost: "10.0.0.9", sshPort: 2222, startedAt, durationHours: 2 } } }),
      "DELETE latens.trade/api/v1/agent/rentals/lr_42": () => {
        rentalState = "terminated";
        return { json: { rental: { status: "terminated" } } };
      },
      "GET api.tensorgrid.run/api/v1/gpu/offers": () => ({ json: { offers: [] } }),
      "GET www.idlex.network/api/network/rentals/nodes": () => ({ json: { nodes: [] } }),
      "POST www.idlex.network/api/network/x402/jobs": (c) =>
        c.headers["x-payment"]
          ? { json: { jobId: "ij_1", payment: { state: "pending" } } }
          : { status: 402, json: { accepts: [{ scheme: "exact", network: "eip155:4663", maxAmountRequired: "4000", asset: USDG_MAINNET, payTo: IDLEX_HOLDER_VAULT, extra: { typed_data: buildTransferAuthorization(env.payer.account.address, IDLEX_HOLDER_VAULT, 4000n) } }] } },
      "GET www.idlex.network/api/network/jobs/ij_1": () => ({ json: { id: "ij_1", status: jobState, output_text: jobState === "verified" ? "A GPU is a parallel processor." : undefined, payment: { state: jobState === "verified" ? "settled" : "pending" } } }),
    });
    const service = new MeterraService({
      publicClient: env.client as never,
      agentWallet: env.agent as never,
      payerWallet: payerKey ? (env.payer as never) : undefined,
      vault: env.vault,
      store: new MemoryStore(),
      fetch: fetch as never,
      sshPublicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMeterraTestKey test",
    });
    return { service, calls };
  }

  beforeAll(async () => {
    env = await startChain();
    await env.setup([
      [LATENS_TREASURY, "latens"],
      [env.payer.account.address, "idlex"],
    ]);
  }, 30_000);

  afterAll(() => env?.stop());

  it("quotes with the vault's policy applied to every offer", async () => {
    const { service } = makeService();
    const q = await service.quote({ gpu: "RTX 4090", durationMinutes: 90 });
    const cheap = q.offers.find((o) => o.offer_id === "latens:vast-777")!;
    const pricey = q.offers.find((o) => o.offer_id === "latens:vast-pricey")!;
    expect(cheap).toMatchObject({ estimated_total_usdg: "1", billed_minutes: 120, within_policy: true, blocked_by: [] });
    expect(pricey.within_policy).toBe(false);
    expect(pricey.blocked_by.join(" ")).toMatch(/above the 3.00 USDG limit/);
    expect(q.budget).toMatchObject({ can_spend_now_usdg: "20", remaining_today_usdg: "60" });
    expect(q.sources.every((s) => s.ok)).toBe(true);
  });

  it("rents, reports status, stops and writes a receipt that matches the chain", async () => {
    const { service, calls } = makeService();
    const before = await env.balanceOf(LATENS_TREASURY);
    const rented = await service.rent({ offerId: "latens:vast-777", durationMinutes: 90 });
    const t = rented.transaction;
    expect(t).toMatchObject({ state: "ACTIVE", marketplace: "latens", vault_job_id: "1", payment_route: "vault_transfer", destination: LATENS_TREASURY, committed_usdg: "1" });
    expect(t.history.map((h) => h.state)).toEqual(["REQUESTED", "QUOTED", "POLICY_APPROVED", "FUNDED", "PAYMENT_INITIATED", "ACTIVE"]);
    expect(t.payments).toHaveLength(1);
    expect((await env.balanceOf(LATENS_TREASURY)) - before).toBe(1_000_000n);
    // The access token is never shown to the agent.
    expect(JSON.stringify(rented)).not.toContain("lat_secret_token");
    const settle = calls.find((c) => c.method === "POST" && c.headers["x-payment"])!;
    expect(JSON.parse(Buffer.from(settle.headers["x-payment"]!, "base64").toString())).toMatchObject({ quoteId: "lq_9", payer: env.vault });

    rentalState = "running";
    const status = await service.status({ transactionId: t.id });
    expect(status.marketplace_status).toMatchObject({ state: "running", connect: { ssh: "ssh -p 2222 root@10.0.0.9" } });
    expect(status.vault_job).toMatchObject({ status: "Open", paid_usdg: "1", committed_usdg: "1" });

    const stopped = await service.stop({ transactionId: t.id, agentSeconds: 2900 });
    expect(stopped.transaction.state).toBe("RECONCILING");
    expect(stopped.transaction.reconciliation).toMatchObject({ status: "consistent", deliveredValue: "1000000" });
    const job = await readJob(env.client, env.vault, 1n);
    expect(job.status).toBe("Closed");
    expect(job.deliveredSeconds).toBe(2900);

    const r = await service.receipts({ transactionId: t.id });
    expect(r.receipts[0]).toMatchObject({ receipt_matches_chain: true, state: "RECONCILING" });
    const v = await readVault(env.client, env.vault);
    expect(v.committed).toBe(0n);
    expect(v.openJobCount).toBe(0);
  });

  it("refuses before any transaction when the policy says no", async () => {
    const { service } = makeService();
    const err = await service.rent({ offerId: "latens:vast-pricey", durationMinutes: 60 }).catch((e) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect(err.code).toBe("policy");
    const v = await readVault(env.client, env.vault);
    expect(v.jobCount).toBe(1);
  });

  it("refuses an offer that has gone", async () => {
    const { service } = makeService();
    await expect(service.rent({ offerId: "latens:nope", durationMinutes: 60 })).rejects.toMatchObject({ code: "offer_gone" });
  });

  it("runs a per-job purchase through an approved payer wallet and closes it once verified", async () => {
    const { service } = makeService(true);
    const payerBefore = await env.balanceOf(env.payer.account.address);
    jobState = "queued";
    const res = await service.runJob({ marketplace: "idlex", kind: "text", model: "qwen2.5-3b", prompt: "What is a GPU?", maxPriceUsdg: 5000n });
    expect(res.transaction).toMatchObject({ state: "ACTIVE", payment_route: "x402_relay", gpu: "JOB", committed_usdg: "0.004" });
    expect((await env.balanceOf(env.payer.account.address)) - payerBefore).toBe(4000n);

    jobState = "verified";
    const status = await service.status({ transactionId: res.transaction.id });
    expect(status.marketplace_status?.output).toMatchObject({ text: "A GPU is a parallel processor." });
    expect(status.transaction.state).toBe("RECONCILING");
    expect(status.vault_job?.status).toBe("Closed");
    const r = await service.receipts({ transactionId: res.transaction.id });
    expect(r.receipts[0]!.receipt_matches_chain).toBe(true);
  });

  it("will not pay more for a job than the agent allowed", async () => {
    const { service } = makeService(true);
    await expect(service.runJob({ marketplace: "idlex", kind: "text", model: "qwen2.5-3b", prompt: "x", maxPriceUsdg: 3999n })).rejects.toMatchObject({ code: "over_limit" });
  });

  it("explains that jobs need a payer wallet or a key", async () => {
    const { service } = makeService(false);
    await expect(service.runJob({ marketplace: "idlex", kind: "text", model: "qwen2.5-3b", prompt: "x", maxPriceUsdg: 5000n })).rejects.toMatchObject({ code: "route_unavailable" });
  });

  it("exposes exactly the seven tools from the brief, and returns readable errors", async () => {
    expect(TOOLS.map((t) => t.name)).toEqual(["gpu_quote", "gpu_rent", "run_job", "gpu_status", "gpu_stop", "receipts", "vault"]);
    const { service } = makeService();
    const bad = await callTool(service, TOOLS.find((t) => t.name === "gpu_rent")!, { offer_id: "latens:vast-777", duration_minutes: -5 });
    expect(bad.isError).toBe(true);
    expect(JSON.parse(bad.content[0]!.text)).toMatchObject({ code: "invalid_input" });
    const v = await callTool(service, TOOLS.find((t) => t.name === "vault")!, {});
    const parsed = JSON.parse(v.content[0]!.text);
    expect(parsed).toMatchObject({ mode: "spend", agent: { active: true } });
  });

  it("serves only read tools when hosted", async () => {
    const service = new MeterraService({ hosted: true, publicClient: env.client as never, fetch: fakeFetch({}).fetch as never });
    await expect(service.rent({ offerId: "latens:x", durationMinutes: 60 })).rejects.toMatchObject({ code: "local_only" });
    const v = await service.vault({ vault: env.vault as Address });
    expect(v.mode).toBe("hosted");
    expect(v.balance_usdg).toBeDefined();
  });
});
