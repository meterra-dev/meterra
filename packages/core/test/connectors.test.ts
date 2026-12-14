import { describe, expect, it, vi } from "vitest";
import type { Address, Hex } from "viem";
import {
  Aggregator,
  HttpClient,
  IdlexConnector,
  LatensConnector,
  MarketplaceError,
  TensorGridConnector,
  UnsupportedOperationError,
  base64Json,
  buildTransferAuthorization,
  compareOffers,
  estimateCost,
  fromBase64Json,
  joinLocation,
  parse402,
  type Connector,
  type Offer,
  type Payer,
} from "../src/index";

const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const PAY_TO = "0x787b000000000000000000000000000000005b51" as Address;
const WALLET = "0x1111111111111111111111111111111111111111" as Address;
const VAULT = "0x2222222222222222222222222222222222222222" as Address;

interface Call {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}
type Handler = (call: Call) => { status?: number; json?: unknown; headers?: Record<string, string> } | Promise<{ status?: number; json?: unknown; headers?: Record<string, string> }>;

function fakeFetch(routes: Record<string, Handler | Handler[]>) {
  const calls: Call[] = [];
  const counters: Record<string, number> = {};
  const fn = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const call = { method, url, headers, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const key = `${method} ${url.pathname}`;
    const route = routes[key];
    if (!route) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    const i = (counters[key] = (counters[key] ?? -1) + 1);
    const handler = Array.isArray(route) ? route[Math.min(i, route.length - 1)]! : route;
    const out = await handler(call);
    return new Response(out.json === undefined ? "" : JSON.stringify(out.json), { status: out.status ?? 200, headers: out.headers });
  });
  return { fetch: fn, calls };
}

function x402Body(amount: string, extra: Record<string, unknown> = {}) {
  return {
    x402Version: 1,
    error: "X-PAYMENT header is required",
    accepts: [{ scheme: "exact", network: "eip155:4663", maxAmountRequired: amount, asset: USDG, payTo: PAY_TO, extra }],
  };
}

function walletPayer(): Payer & { signed: unknown[]; transfers: [Address, bigint][] } {
  const signed: unknown[] = [];
  const transfers: [Address, bigint][] = [];
  return {
    address: WALLET,
    kind: "wallet",
    signed,
    transfers,
    transfer: async (to, amount) => {
      transfers.push([to, amount]);
      return "0xabc" as Hex;
    },
    signMessage: async () => "0xsig" as Hex,
    signTypedData: async (td) => {
      signed.push(td);
      return "0xtypedsig" as Hex;
    },
  };
}

function vaultLikePayer(): Payer & { transfers: [Address, bigint][]; messages: string[] } {
  const transfers: [Address, bigint][] = [];
  const messages: string[] = [];
  return {
    address: VAULT,
    kind: "vault",
    transfers,
    messages,
    transfer: async (to, amount) => {
      transfers.push([to, amount]);
      return "0xvaulttx" as Hex;
    },
    signMessage: async (m) => {
      messages.push(m);
      return `0x${"00".repeat(65)}` as Hex;
    },
  };
}

// ---------------------------------------------------------------------------------------------------

describe("joinLocation", () => {
  it("keeps each part once", () => {
    expect(joinLocation("Washington, US", "US")).toBe("Washington, US");
    expect(joinLocation("EU-RO-1", "ro")).toBe("EU-RO-1, ro");
    expect(joinLocation(" us ", "US")).toBe("us");
    expect(joinLocation(null, undefined, "")).toBeNull();
  });
});

describe("HttpClient", () => {
  it("retries a safe request after 503 and returns the answer", async () => {
    const { fetch, calls } = fakeFetch({ "GET /x": [() => ({ status: 503, json: { error: "busy" } }), () => ({ json: { ok: true } })] });
    const http = new HttpClient({ baseUrl: "https://m.test", marketplace: "latens", fetch, backoffMs: 1 });
    const res = await http.request<{ ok: boolean }>({ path: "/x" });
    expect(res.data.ok).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it("never retries a POST that is not marked safe", async () => {
    const { fetch, calls } = fakeFetch({ "POST /pay": () => ({ status: 503, json: { error: "busy" } }) });
    const http = new HttpClient({ baseUrl: "https://m.test", marketplace: "latens", fetch, backoffMs: 1 });
    await expect(http.request({ method: "POST", path: "/pay", body: {} })).rejects.toMatchObject({ status: 503, code: "busy", retryable: true });
    expect(calls).toHaveLength(1);
  });

  it("does not retry client errors and keeps the marketplace's message", async () => {
    const { fetch, calls } = fakeFetch({ "GET /q": () => ({ status: 403, json: { error: "over_price_cap", message: "Above the cap" } }) });
    const http = new HttpClient({ baseUrl: "https://m.test", marketplace: "tensorgrid", fetch, backoffMs: 1 });
    const err = await http.request({ path: "/q" }).catch((e) => e);
    expect(err).toBeInstanceOf(MarketplaceError);
    expect(err.message).toBe("403: Above the cap");
    expect(err.code).toBe("over_price_cap");
    expect(calls).toHaveLength(1);
  });

  it("times out a request that hangs", async () => {
    const fetch = vi.fn((_u: string, init?: RequestInit) => new Promise<Response>((_r, reject) => init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))));
    const http = new HttpClient({ baseUrl: "https://m.test", marketplace: "idlex", fetch, timeoutMs: 20, retries: 1, backoffMs: 1 });
    await expect(http.request({ path: "/slow" })).rejects.toMatchObject({ code: "timeout" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("treats allowed statuses as answers", async () => {
    const { fetch } = fakeFetch({ "POST /buy": () => ({ status: 402, json: x402Body("100") }) });
    const http = new HttpClient({ baseUrl: "https://m.test", marketplace: "idlex", fetch });
    const res = await http.request({ method: "POST", path: "/buy", allow: [402] });
    expect(res.status).toBe(402);
  });
});

describe("x402", () => {
  it("accepts only USDG on Robinhood Chain", () => {
    const body = {
      accepts: [
        { scheme: "exact", network: "eip155:8453", maxAmountRequired: "5", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAY_TO },
        { scheme: "exact", network: "eip155:4663", maxAmountRequired: "5", asset: "0x0000000000000000000000000000000000000001", payTo: PAY_TO },
        { scheme: "exact", network: "eip155:4663", maxAmountRequired: "abc", asset: USDG, payTo: PAY_TO },
        { scheme: "exact", network: "eip155:4663", maxAmountRequired: "3300", asset: USDG.toLowerCase(), payTo: PAY_TO },
      ],
    };
    const accepts = parse402(body);
    expect(accepts).toHaveLength(1);
    expect(accepts[0]!.amount).toBe(3300n);
  });

  it("reads the v2 header when the body has no options", () => {
    const header = base64Json({ x402Version: 2, accepts: [{ scheme: "exact", network: "eip155:4663", amount: "42", asset: USDG, payTo: PAY_TO }] });
    const accepts = parse402({}, new Headers({ "payment-required": header }));
    expect(accepts[0]!.amount).toBe(42n);
  });
});

// ---------------------------------------------------------------------------------------------------

const tgOffer = {
  gpu: "H100",
  gpu_name: "NVIDIA H100 80GB",
  instance_type: "h100-1x",
  num_gpus: 1,
  vram_gb: 80,
  cloud: "secure",
  regions: ["eu-6350"],
  hourly_usd: 2.0,
  our_usdc_per_hour: 2.2,
  boot_min: 2,
  boot_max: 6,
  rentable: true,
  max_minutes_now: 600,
};

describe("TensorGrid connector", () => {
  it("maps live offers to Meterra's format", async () => {
    const { fetch, calls } = fakeFetch({
      "GET /api/v1/gpu/offers": () => ({ json: { offers: [tgOffer, { ...tgOffer, instance_type: "b200-2x", gpu: "B200", gpu_name: "B200", num_gpus: 2, our_usdc_per_hour: 20, rentable: false, not_rentable_reason: "one_gpu_per_rental" }, { gpu: "bad" }] } }),
    });
    const tg = new TensorGridConnector({ fetch });
    const offers = await tg.getOffers({ gpu: "H100", maxHourlyRate: 3_000_000n });
    expect(calls[0]!.url.searchParams.get("gpu")).toBe("H100");
    expect(calls[0]!.url.searchParams.get("max_usd_per_hour")).toBe("3");
    expect(offers).toHaveLength(2);
    const o = offers[0]!;
    expect(o).toMatchObject({ id: "tensorgrid:secure:h100-1x:eu-6350", hourlyRate: 2_200_000n, billing: "per_second", rentable: true, location: "eu-6350", maxDurationMinutes: 600 });
    expect(o.gpu.key).toBe("H100");
    expect(o.startupMinutes).toEqual({ min: 2, max: 6 });
    expect(offers[1]).toMatchObject({ rentable: false, notRentableReason: "one_gpu_per_rental", hourlyRatePerGpu: 10_000_000n });
  });

  it("falls back to cloud price plus 10% when TensorGrid's price is missing", () => {
    const tg = new TensorGridConnector();
    const o = tg.toOffer({ ...tgOffer, our_usdc_per_hour: undefined }, "now")!;
    expect(o.hourlyRate).toBe(2_200_000n);
  });

  async function quoteFor(fetch: ReturnType<typeof fakeFetch>["fetch"], payer: Address) {
    const tg = new TensorGridConnector({ fetch });
    const offer = tg.toOffer(tgOffer, "now")!;
    const request = { offer, durationMinutes: 90, payer, sshPublicKey: "ssh-ed25519 AAAA test" };
    return { tg, request, quote: await tg.getQuote(request) };
  }

  it("rents over x402 with a wallet, checking what it signs", async () => {
    const typed = buildTransferAuthorization(WALLET, PAY_TO, 3_300_000n);
    const { fetch, calls } = fakeFetch({
      "POST /api/v1/gpu/quote": () => ({ json: { amount: "3300000", quote_id: "q1" } }),
      "POST /api/v1/gpu/rentals": [
        () => ({ status: 402, json: x402Body("3300000", { typed_data: typed, quote_token: "tok" }) }),
        () => ({ json: { job_id: "job_9", rental_token: "rt_secret" } }),
      ],
    });
    const payer = walletPayer();
    const { tg, request, quote } = await quoteFor(fetch, WALLET);
    expect(quote.total).toBe(3_300_000n);
    expect(quote.meterraFee).toBe(33_000n);
    const handle = await tg.createRental(quote, request, payer);
    expect(handle).toMatchObject({ nativeId: "job_9", accessToken: "rt_secret", kind: "rental" });
    expect(payer.signed).toHaveLength(1);
    const paidCall = calls.filter((c) => c.url.pathname === "/api/v1/gpu/rentals")[1]!;
    const payment = fromBase64Json(paidCall.headers["x-payment"]!) as { payload: { signature: string; quote_token: string; authorization: { value: string } } };
    expect(payment.payload.signature).toBe("0xtypedsig");
    expect(payment.payload.quote_token).toBe("tok");
    expect(payment.payload.authorization.value).toBe("3300000");
    expect(paidCall.headers["idempotency-key"]).toMatch(/^meterra-/);
    expect(paidCall.body).toMatchObject({ instance_type: "h100-1x", cloud: "secure", region: "eu-6350", minutes: 90 });
  });

  it("refuses to sign a payment to a different address or amount", async () => {
    const wrong = buildTransferAuthorization(WALLET, "0x9999999999999999999999999999999999999999" as Address, 3_300_000n);
    const { fetch } = fakeFetch({
      "POST /api/v1/gpu/quote": () => ({ json: { amount: "3300000" } }),
      "POST /api/v1/gpu/rentals": () => ({ status: 402, json: x402Body("3300000", { typed_data: wrong }) }),
    });
    const payer = walletPayer();
    const { tg, request, quote } = await quoteFor(fetch, WALLET);
    await expect(tg.createRental(quote, request, payer)).rejects.toThrow(/recipient differs/);
    expect(payer.signed).toHaveLength(0);
  });

  it("refuses when the price rose after the quote", async () => {
    const { fetch } = fakeFetch({
      "POST /api/v1/gpu/quote": () => ({ json: { amount: "3300000" } }),
      "POST /api/v1/gpu/rentals": () => ({ status: 402, json: x402Body("4000000", { typed_data: buildTransferAuthorization(WALLET, PAY_TO, 4_000_000n) }) }),
    });
    const { tg, request, quote } = await quoteFor(fetch, WALLET);
    await expect(tg.createRental(quote, request, walletPayer())).rejects.toMatchObject({ code: "price_changed" });
  });

  it("lets a vault sign in with ERC-1271, top up credits and rent", async () => {
    let credited = false;
    const { fetch, calls } = fakeFetch({
      "POST /api/v1/auth/nonce": () => ({ json: { nonce: "n1", message: "tensorgrid.run wants you to sign in" } }),
      "POST /api/v1/auth/verify": () => ({ json: { token: "tgs_session" } }),
      "POST /api/v1/account/keys": () => ({ json: { key: "tgk_new" } }),
      "POST /api/v1/gpu/quote": () => ({ json: { amount_usdc: "3.3" } }),
      "GET /api/v1/account": () => ({ json: { credits: { available: credited ? "5" : "1" }, deposit: { pay_to: PAY_TO } } }),
      "POST /api/v1/account/gpu/rentals": () => ({ json: { id: "r_1" } }),
    });
    const vault = vaultLikePayer();
    const tg = new TensorGridConnector({ fetch });
    const key = await tg.createApiKey(vault, { dailyCap: 20_000_000n });
    expect(key).toBe("tgk_new");
    expect(vault.messages).toEqual(["tensorgrid.run wants you to sign in"]);
    const verify = calls.find((c) => c.url.pathname === "/api/v1/auth/verify")!;
    expect(verify.body).toMatchObject({ nonce: "n1", message: "tensorgrid.run wants you to sign in" });
    expect(calls.find((c) => c.url.pathname === "/api/v1/account/keys")!.body).toMatchObject({ daily_cap_usdc: "20" });

    const offer = tg.toOffer(tgOffer, "now")!;
    const request = { offer, durationMinutes: 90, payer: VAULT, sshPublicKey: "ssh-ed25519 AAAA" };
    const quote = await tg.getQuote(request);
    expect(quote.total).toBe(3_300_000n);
    vault.transfer = async (to, amount) => {
      vault.transfers.push([to, amount]);
      credited = true;
      return "0xvaulttx" as Hex;
    };
    const handle = await tg.createRental(quote, request, vault);
    expect(handle.nativeId).toBe("r_1");
    expect(vault.transfers).toEqual([[PAY_TO, 2_300_000n]]);
    const rent = calls.find((c) => c.url.pathname === "/api/v1/account/gpu/rentals")!;
    expect(rent.headers.authorization).toBe("Bearer tgk_new");
    expect(rent.body).toMatchObject({ instance_type: "h100-1x", max_minutes: 90 });
  });

  it("reads rental status and stops it", async () => {
    const { fetch } = fakeFetch({
      "GET /api/v1/gpu/rentals/job_9": () => ({ json: { state: "active", meter: { seconds: 1800, accrued_usdc: "1.1" }, connect: { ssh: "ssh root@1.2.3.4" }, ends_at: "2026-12-14T13:00:00Z" } }),
      "DELETE /api/v1/gpu/rentals/job_9": () => ({ json: { state: "terminated", meter: { charged_usdc: "1.1", released_usdc: "2.2" } } }),
    });
    const tg = new TensorGridConnector({ fetch });
    const handle = { marketplace: "tensorgrid" as const, kind: "rental" as const, nativeId: "job_9", accessToken: "rt", startedAt: "now" };
    const status = await tg.getStatus(handle);
    expect(status).toMatchObject({ state: "running", billedSeconds: 1800, charged: 1_100_000n, connect: { ssh: "ssh root@1.2.3.4" } });
    const stop = await tg.stopJob(handle);
    expect(stop).toMatchObject({ stopped: true, charged: 1_100_000n, refunded: 2_200_000n, refundTo: "marketplace_credit" });
  });

  it("reports health from the status endpoint", async () => {
    const { fetch } = fakeFetch({ "GET /api/v1/status": () => ({ json: { components: { gpu_launch: { status: "degraded" } } } }) });
    const h = await new TensorGridConnector({ fetch }).health();
    expect(h.ok).toBe(false);
    expect(h.detail).toBe("GPU launch is degraded");
  });
});

// ---------------------------------------------------------------------------------------------------

const latensOffer = {
  id: "vast-123",
  provider: "vast",
  provider_offer_id: "123",
  gpu_model: "RTX 4090",
  gpu_raw_name: "NVIDIA GeForce RTX 4090",
  gpu_count: 2,
  vram_per_gpu_gb: 24,
  hourly_price_usd: 0.9,
  price_per_gpu_usd: 0.45,
  region: "US-CA",
  country_code: "US",
  availability_status: "available",
  crypto_rentable: true,
};

describe("Latens connector", () => {
  it("maps offers, with whole-hour billing and the rentable flag", async () => {
    const { fetch, calls } = fakeFetch({
      "GET /api/v1/agent/offers": () => ({
        json: { data: [latensOffer, { ...latensOffer, id: "akash-1", provider: "akash", crypto_rentable: false, availability_status: "low" }, { ...latensOffer, id: "x", crypto_rentable: undefined, provider: "runpod" }] },
      }),
    });
    const offers = await new LatensConnector({ fetch }).getOffers({ gpu: "RTX 4090", maxHourlyRate: 2_000_000n, gpuCount: 2 });
    expect(calls[0]!.url.searchParams.get("model")).toBe("RTX 4090");
    expect(calls[0]!.url.searchParams.get("max_price_per_gpu_usd")).toBe("1.0000");
    expect(offers[0]).toMatchObject({ id: "latens:vast-123", hourlyRate: 900_000n, hourlyRatePerGpu: 450_000n, billing: "per_hour", rentable: true, minDurationMinutes: 60, location: "US-CA, US" });
    expect(offers[1]).toMatchObject({ rentable: false, availability: "limited" });
    expect(offers[2]!.rentable).toBe(false);
  });

  it("bills whole hours", () => {
    expect(LatensConnector.billedHours(1)).toBe(1);
    expect(LatensConnector.billedHours(60)).toBe(1);
    expect(LatensConnector.billedHours(61)).toBe(2);
  });

  it("quotes, pays the treasury and settles with the transaction hash", async () => {
    const quoteBody = {
      object: "x402_payment_required",
      quote: { id: "lq_1", hourlyPriceUsd: 0.9, totalUsd: 1.8, paymentAsset: "USDG", paymentAmountRaw: "1800000", treasuryWallet: PAY_TO, quoteExpiresAt: new Date(Date.now() + 600_000).toISOString(), platformFeeBps: 0 },
    };
    const { fetch, calls } = fakeFetch({
      "POST /api/v1/agent/execute": [
        () => ({ status: 402, json: quoteBody }),
        () => ({ json: { object: "x402_execution_receipt", settled: true, rental: { id: "lr_1" }, credentials: { rentalAccessToken: "lat_tok" } } }),
      ],
    });
    const latens = new LatensConnector({ fetch });
    const offer = latens.toOffer(latensOffer, "now")!;
    const request = { offer, durationMinutes: 61, payer: VAULT, sshPublicKey: "ssh-ed25519 AAAA" };
    const quote = await latens.getQuote(request);
    expect(quote).toMatchObject({ total: 1_800_000n, billedMinutes: 120, payTo: PAY_TO, nativeQuoteId: "lq_1", exposure: "full_upfront" });
    expect(calls[0]!.body).toMatchObject({ durationHours: 2, paymentAsset: "USDG", offerId: "vast-123", walletAddress: VAULT });
    const vault = vaultLikePayer();
    const handle = await latens.createRental(quote, request, vault);
    expect(vault.transfers).toEqual([[PAY_TO, 1_800_000n]]);
    expect(handle).toMatchObject({ nativeId: "lr_1", accessToken: "lat_tok" });
    expect(fromBase64Json(calls[1]!.headers["x-payment"]!)).toEqual({ quoteId: "lq_1", txHash: "0xvaulttx", payer: VAULT });
  });

  it("will not pay an expired quote", async () => {
    const latens = new LatensConnector();
    const offer = latens.toOffer(latensOffer, "now")!;
    const quote = { offerId: offer.id, marketplace: "latens" as const, total: 1n, hourlyRate: 1n, billedMinutes: 60, paymentModel: "transfer_tx" as const, payTo: PAY_TO, nativeQuoteId: "q", expiresAt: new Date(Date.now() - 1000).toISOString(), exposure: "full_upfront" as const, refundTerms: "", meterraFee: 0n, context: {} };
    const vault = vaultLikePayer();
    await expect(latens.createRental(quote, { offer, durationMinutes: 60, payer: VAULT }, vault)).rejects.toMatchObject({ code: "quote_expired" });
    expect(vault.transfers).toHaveLength(0);
  });

  it("rejects a quote in another asset", async () => {
    const { fetch } = fakeFetch({ "POST /api/v1/agent/execute": () => ({ status: 402, json: { quote: { id: "q", paymentAsset: "LTNS", paymentAmountRaw: "5", treasuryWallet: PAY_TO } } }) });
    const latens = new LatensConnector({ fetch });
    const offer = latens.toOffer(latensOffer, "now")!;
    await expect(latens.getQuote({ offer, durationMinutes: 60, payer: VAULT, sshPublicKey: "k" })).rejects.toThrow(/LTNS/);
  });

  it("has no job API", async () => {
    await expect(new LatensConnector().submitJob({ kind: "text", model: "x" }, walletPayer())).rejects.toBeInstanceOf(UnsupportedOperationError);
  });
});

// ---------------------------------------------------------------------------------------------------

describe("idlex connector", () => {
  const future = new Date(Date.now() + 3_600_000).toISOString();
  const nodes = {
    rules: { minRate: 0.05, maxRate: 5, maxHours: 24 },
    nodes: [
      { node: "0x4d49fc7af9292538bb95e4fcf85eaabb3de1e35c", gpu: "NVIDIA GeForce RTX 3070", vramMb: 8192, ratePerHour: 250000, online: true, bookedUntil: null, uptime: 0.58 },
      { node: "0x4f49854f863e6a798b4586c38f39cc48cbf5658c", gpu: "NVIDIA GeForce RTX 4060 Laptop GPU", vramMb: 8188, ratePerHour: 250000, online: false, bookedUntil: null, uptime: 0.28 },
      { node: "0x5", gpu: "NVIDIA GeForce RTX 4090", vramMb: 24564, ratePerHour: "1000000", online: true, bookedUntil: future, uptime: 0.9 },
    ],
  };

  it("maps rentable nodes", async () => {
    const { fetch } = fakeFetch({ "GET /api/network/rentals/nodes": () => ({ json: nodes }) });
    const offers = await new IdlexConnector({ fetch }).getOffers();
    expect(offers).toHaveLength(3);
    expect(offers[0]).toMatchObject({ hourlyRate: 250_000n, vramGb: 8, rentable: true, availability: "available", maxDurationMinutes: 1440, workloadTypes: ["api_job"] });
    expect(offers[1]).toMatchObject({ rentable: false, notRentableReason: "Node is offline" });
    expect(offers[1]!.gpu.laptop).toBe(true);
    expect(offers[2]).toMatchObject({ rentable: false, notRentableReason: "Node is booked", hourlyRate: 1_000_000n });
    const only = await new IdlexConnector({ fetch }).getOffers({ gpu: "RTX 3070" });
    expect(only).toHaveLength(1);
  });

  it("runs an x402 job from a wallet within its price limit", async () => {
    const typed = buildTransferAuthorization(WALLET, PAY_TO, 4000n);
    const { fetch, calls } = fakeFetch({
      "POST /api/network/x402/jobs": [() => ({ status: 402, json: x402Body("4000", { typed_data: typed }) }), () => ({ json: { jobId: "j_1", payment: { state: "pending" } } })],
    });
    const idlex = new IdlexConnector({ fetch });
    const res = await idlex.submitJob({ kind: "image", model: "sd15", prompt: "a rig", maxPrice: 5000n, params: { seed: 1 } }, walletPayer());
    expect(res).toMatchObject({ handle: { nativeId: "j_1", kind: "job" }, amount: 4000n });
    expect(calls[0]!.body).toMatchObject({ spec: { kind: "image", params: { model: "sd15", width: 512, seed: 1 } }, maxPrice: 5000, prefer: "cheapest" });
  });

  it("stops before paying above the agent's limit", async () => {
    const { fetch } = fakeFetch({ "POST /api/network/x402/jobs": () => ({ status: 402, json: x402Body("12000", { typed_data: buildTransferAuthorization(WALLET, PAY_TO, 12000n) }) }) });
    const payer = walletPayer();
    await expect(new IdlexConnector({ fetch }).submitJob({ kind: "image", model: "sdxl", prompt: "x", maxPrice: 5000n }, payer)).rejects.toMatchObject({ code: "over_max_price" });
    expect(payer.signed).toHaveLength(0);
  });

  it("explains why a vault cannot pay per job", async () => {
    const err = await new IdlexConnector().submitJob({ kind: "text", model: "qwen2.5-3b", prompt: "hi" }, vaultLikePayer()).catch((e) => e);
    expect(err).toBeInstanceOf(UnsupportedOperationError);
    expect(err.message).toMatch(/cannot sign an x402 payment/);
  });

  it("reads job status and output", async () => {
    const { fetch } = fakeFetch({ "GET /api/network/jobs/j_1": () => ({ json: { id: "j_1", status: "verified", output_url: "/out/j_1.png", payment: { state: "settled" } } }) });
    const idlex = new IdlexConnector({ fetch });
    const handle = { marketplace: "idlex" as const, kind: "job" as const, nativeId: "j_1", startedAt: "now" };
    const status = await idlex.getStatus(handle);
    expect(status.state).toBe("completed");
    expect(status.output?.url).toBe("https://www.idlex.network/out/j_1.png");
    expect((await idlex.getPaymentStatus(handle)).state).toBe("settled");
  });
});

// ---------------------------------------------------------------------------------------------------

describe("aggregator", () => {
  function fake(slug: "tensorgrid" | "latens" | "idlex", behavior: () => Promise<Offer[]>): Connector {
    const base = new IdlexConnector();
    return Object.assign(Object.create(Object.getPrototypeOf(base)), base, { slug, getOffers: behavior, health: async () => ({ marketplace: slug, ok: true, latencyMs: 1, checkedAt: "", detail: "ok" }) });
  }
  const tg = new TensorGridConnector();
  const lt = new LatensConnector();
  const a = tg.toOffer(tgOffer, "now")!;
  const b = lt.toOffer({ ...latensOffer, gpu_count: 1, hourly_price_usd: 1.5, price_per_gpu_usd: 1.5, gpu_raw_name: "H100 PCIe", gpu_model: "H100" }, "now")!;
  const c = lt.toOffer({ ...latensOffer, id: "vast-9", gpu_count: 1, hourly_price_usd: 1.0, price_per_gpu_usd: 1.0, gpu_raw_name: "H100 SXM", gpu_model: "H100", crypto_rentable: false }, "now")!;

  it("isolates a failing and a hanging marketplace", async () => {
    const agg = new Aggregator(
      [fake("tensorgrid", async () => [a]), fake("latens", async () => { throw new Error("boom"); }), fake("idlex", () => new Promise(() => {}))],
      { timeoutMs: 50 },
    );
    const res = await agg.getOffers({ gpu: "H100" });
    expect(res.offers.map((o) => o.id)).toEqual([a.id]);
    const byMarket = Object.fromEntries(res.sources.map((s) => [s.marketplace, s]));
    expect(byMarket.tensorgrid).toMatchObject({ ok: true, count: 1 });
    expect(byMarket.latens).toMatchObject({ ok: false, error: "boom" });
    expect(byMarket.idlex!.ok).toBe(false);
    expect(byMarket.idlex!.error).toMatch(/did not answer/);
  });

  it("puts rentable offers first, then the cheapest per GPU hour", async () => {
    const agg = new Aggregator([fake("tensorgrid", async () => [a]), fake("latens", async () => [c, b])]);
    const res = await agg.getOffers({ gpu: "H100" });
    expect(res.offers.map((o) => o.id)).toEqual([b.id, a.id, c.id]);
    expect([c, a, b].sort(compareOffers).map((o) => o.id)).toEqual([b.id, a.id, c.id]);
    const rentable = await agg.getOffers({ gpu: "H100", rentableOnly: true, maxHourlyRate: 2_000_000n });
    expect(rentable.offers.map((o) => o.id)).toEqual([b.id]);
  });

  it("only asks the marketplaces requested", async () => {
    const latensCall = vi.fn(async () => [b]);
    const agg = new Aggregator([fake("tensorgrid", async () => [a]), fake("latens", latensCall)]);
    const res = await agg.getOffers({ marketplaces: ["tensorgrid"] });
    expect(latensCall).not.toHaveBeenCalled();
    expect(res.sources).toHaveLength(1);
  });

  it("estimates cost with each marketplace's rounding", () => {
    expect(estimateCost(a, 90)).toEqual({ billedMinutes: 90, cost: 3_300_000n });
    expect(estimateCost(a, 1)).toEqual({ billedMinutes: 10, cost: 366_667n });
    expect(estimateCost(b, 61)).toEqual({ billedMinutes: 120, cost: 3_000_000n });
  });
});
