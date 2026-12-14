import type { Address } from "viem";
import { normalizeGpu, findGpu } from "../gpu";
import { MARKETPLACES } from "../marketplaces";
import { fromUnits, toUnits, usdToUnits } from "../money";
import { feeFor } from "../fees";
import type {
  Capabilities,
  ConnectorHealth,
  ExecutionHandle,
  ExecutionStatus,
  MarketplaceReceipt,
  Offer,
  OfferQuery,
  Quote,
  QuoteRequest,
  StopResult,
} from "../types";
import {
  BaseConnector,
  HttpClient,
  MarketplaceError,
  asArray,
  asRecord,
  joinLocation,
  num,
  str,
  type FetchLike,
  type JobSpec,
  type Payer,
} from "./base";
import { assertUsdgAuthorization, parse402, xPaymentHeader } from "./x402";

const START_TIMEOUT_MINUTES = 25;

export const TENSORGRID_CAPABILITIES: Capabilities = {
  offers: "supported",
  quote: "supported",
  availability: "supported",
  rental: "supported",
  job: "supported",
  status: "supported",
  stop: "supported",
  paymentStatus: "supported",
  receipt: "supported",
  refundStatus: "supported",
  billing: "per_second",
  paymentModels: ["x402_exact", "prepaid_credits"],
  vaultPayment: "unverified",
  exposure: "held_then_metered",
  startRefundMinutes: START_TIMEOUT_MINUTES,
  refundTerms:
    "Billed per second from the moment the machine is ready. Stopping early returns unused time as TensorGrid credit. A GPU that is not ready within 25 minutes is refunded in full as credit.",
  notes: [
    "One active GPU rental per TensorGrid account.",
    "Refunds for unused time are TensorGrid credit, not USDG on chain.",
    "Contract wallets, such as a Meterra vault, top up credits with a plain USDG transfer and sign in with ERC-1271. TensorGrid documents this; Meterra has not run a paid end-to-end test yet.",
    "x402 payments need a wallet that can sign EIP-3009, so they use a payer wallet rather than the vault.",
  ],
};

export interface TensorGridOptions {
  apiBase?: string;
  /** TensorGrid API key (tgk_...) of the account that pays from credits. */
  apiKey?: string;
  fetch?: FetchLike;
  timeoutMs?: number;
}

/** TensorGrid's offer as its API returns it. Every field is optional because Meterra reads defensively. */
interface TgOffer {
  gpu?: string;
  gpu_name?: string;
  instance_type?: string;
  num_gpus?: number;
  vram_gb?: number | null;
  cloud?: string;
  regions?: string[];
  region?: string;
  hourly_usd?: number;
  our_usdc_per_hour?: number | string;
  boot_min?: number;
  boot_max?: number;
  rentable?: boolean;
  not_rentable_reason?: string | null;
  max_minutes_now?: number | null;
}

export class TensorGridConnector extends BaseConnector {
  readonly slug = "tensorgrid" as const;
  readonly capabilities = TENSORGRID_CAPABILITIES;
  protected readonly http: HttpClient;
  private apiKey: string | undefined;

  constructor(options: TensorGridOptions = {}) {
    super();
    this.http = new HttpClient({
      baseUrl: options.apiBase ?? MARKETPLACES.tensorgrid.apiBase,
      marketplace: "tensorgrid",
      fetch: options.fetch,
      timeoutMs: options.timeoutMs,
    });
    this.apiKey = options.apiKey;
  }

  setApiKey(apiKey: string): void {
    this.apiKey = apiKey;
  }

  // ------------------------------------------------------------------------------------------------
  // Offers and quotes
  // ------------------------------------------------------------------------------------------------

  async getOffers(query: OfferQuery = {}): Promise<Offer[]> {
    const wanted = query.gpu ? (findGpu(query.gpu)?.key ?? query.gpu) : undefined;
    const res = await this.http.request({
      path: "/api/v1/gpu/offers",
      query: {
        gpu: wanted,
        max_usd_per_hour: query.maxHourlyRate !== undefined ? fromUnits(query.maxHourlyRate) : undefined,
        limit: Math.min(query.limit ?? 100, 200),
      },
    });
    const body = asRecord(res.data);
    const list = asArray(body.offers ?? body.data ?? res.data);
    const fetchedAt = new Date().toISOString();
    return list.map((raw) => this.toOffer(raw as TgOffer, fetchedAt)).filter((o): o is Offer => o !== null);
  }

  /** Converts one TensorGrid offer. Returns null when it lacks the fields a rental needs. */
  toOffer(o: TgOffer, fetchedAt: string): Offer | null {
    const label = o.gpu_name ?? o.gpu;
    const instanceType = o.instance_type ?? o.gpu;
    const cloud = o.cloud;
    const region = o.region ?? o.regions?.[0] ?? null;
    if (!label || !instanceType || !cloud) return null;
    const count = Math.max(1, Math.trunc(num(o.num_gpus) ?? 1));
    const ours = num(o.our_usdc_per_hour);
    const market = num(o.hourly_usd);
    // TensorGrid's own price is the cloud rate plus 10%; fall back to that rule if only the cloud rate is sent.
    const hourly = ours !== null ? usdToUnits(ours) : market !== null ? usdToUnits(market * 1.1) : null;
    if (hourly === null || hourly <= 0n) return null;
    const bootMin = num(o.boot_min);
    const bootMax = num(o.boot_max);
    const rentable = o.rentable !== false;
    return {
      id: `tensorgrid:${cloud}:${instanceType}:${region ?? "any"}`,
      marketplace: "tensorgrid",
      nativeId: `${cloud}:${instanceType}:${region ?? "any"}`,
      gpu: normalizeGpu(label),
      gpuLabel: label,
      gpuCount: count,
      vramGb: num(o.vram_gb),
      hourlyRate: hourly,
      hourlyRatePerGpu: hourly / BigInt(count),
      pricingUnit: "second",
      billing: "per_second",
      availability: rentable ? "available" : "unavailable",
      location: joinLocation(region),
      startupMinutes: bootMin !== null && bootMax !== null ? { min: bootMin, max: bootMax } : null,
      minDurationMinutes: 10,
      maxDurationMinutes: num(o.max_minutes_now),
      paymentModels: ["x402_exact", "prepaid_credits"],
      refundTerms: TENSORGRID_CAPABILITIES.refundTerms,
      workloadTypes: ["ssh"],
      rentable,
      notRentableReason: rentable ? null : (o.not_rentable_reason ?? "Not rentable right now"),
      provider: cloud,
      fetchedAt,
    };
  }

  private rentalBody(request: QuoteRequest): Record<string, unknown> {
    const [cloud, instanceType, region] = request.offer.nativeId.split(":");
    if (!cloud || !instanceType) throw new Error(`Malformed TensorGrid offer id: ${request.offer.nativeId}`);
    if (!request.sshPublicKey) throw new Error("TensorGrid rentals need an SSH public key.");
    return {
      payer: request.payer,
      instance_type: instanceType,
      cloud,
      region: region === "any" ? undefined : region,
      minutes: Math.ceil(request.durationMinutes),
      ssh_public_key: request.sshPublicKey,
    };
  }

  async getQuote(request: QuoteRequest): Promise<Quote> {
    const res = await this.http.request({
      method: "POST",
      path: "/api/v1/gpu/quote",
      body: this.rentalBody(request),
      retrySafe: true,
    });
    const q = asRecord(res.data);
    const minutes = Math.ceil(request.durationMinutes);
    const estimated = (request.offer.hourlyRate * BigInt(minutes) + 59n) / 60n;
    const total = readAmount(q, ["amount", "amount_units", "max_amount_required"], ["amount_usdc", "total_usdc", "price_usdc", "usdc"]) ?? estimated;
    return {
      offerId: request.offer.id,
      marketplace: "tensorgrid",
      total,
      hourlyRate: request.offer.hourlyRate,
      billedMinutes: minutes,
      paymentModel: "x402_exact",
      payTo: (str(q.pay_to) ?? str(q.payTo)) as Address | null,
      nativeQuoteId: str(q.quote_id) ?? str(q.id),
      expiresAt: str(q.expires_at),
      exposure: "held_then_metered",
      refundTerms: TENSORGRID_CAPABILITIES.refundTerms,
      meterraFee: feeFor(total),
      context: { estimated: total === estimated, checks: q.checks ?? null },
    };
  }

  // ------------------------------------------------------------------------------------------------
  // Accounts (for vaults, which pay from credits)
  // ------------------------------------------------------------------------------------------------

  /**
   * Signs `payer` in to TensorGrid and creates an API key with a daily cap. For a vault the message is
   * approved on chain for ERC-1271, which is how TensorGrid documents sign-in for contract wallets.
   */
  async createApiKey(payer: Payer, options: { name?: string; dailyCap?: bigint } = {}): Promise<string> {
    const nonceRes = await this.http.request({ method: "POST", path: "/api/v1/auth/nonce", body: { address: payer.address } });
    const n = asRecord(nonceRes.data);
    const nonce = str(n.nonce);
    const message = str(n.message);
    if (!nonce || !message) throw new MarketplaceError("tensorgrid", "Sign-in nonce missing from the answer", nonceRes.status, null, false);
    const signature = await payer.signMessage(message);
    const verify = await this.http.request({ method: "POST", path: "/api/v1/auth/verify", body: { nonce, signature, message } });
    const token = str(asRecord(verify.data).token);
    if (!token) throw new MarketplaceError("tensorgrid", "Sign-in did not return a session", verify.status, null, false);
    const keyRes = await this.http.request({
      method: "POST",
      path: "/api/v1/account/keys",
      headers: { authorization: `Bearer ${token}` },
      body: {
        name: options.name ?? "meterra",
        ...(options.dailyCap !== undefined ? { daily_cap_usdc: fromUnits(options.dailyCap) } : {}),
      },
    });
    const k = asRecord(keyRes.data);
    const key = str(k.key) ?? str(k.secret) ?? str(asRecord(k.key).secret);
    if (!key) throw new MarketplaceError("tensorgrid", "Key creation did not return a key", keyRes.status, null, false);
    this.apiKey = key;
    return key;
  }

  /** The signed-in account: credit balance and the address to send USDG to for credits. */
  async getAccount(): Promise<{ available: bigint | null; held: bigint | null; depositPayTo: Address | null; raw: unknown }> {
    const res = await this.http.request({ path: "/api/v1/account", headers: this.authHeaders() });
    const a = asRecord(res.data);
    const deposit = asRecord(a.deposit);
    const credits = asRecord(a.credits);
    return {
      available: readAmount(credits, ["available_units"], ["available", "available_usdc"]) ?? readAmount(a, [], ["available_usdc", "balance_usdc"]),
      held: readAmount(credits, ["held_units"], ["held", "held_usdc"]),
      depositPayTo: (str(deposit.pay_to) as Address | null) ?? null,
      raw: res.data,
    };
  }

  private authHeaders(): Record<string, string> {
    if (!this.apiKey) throw new Error("A TensorGrid API key is required for this step. Create one with createApiKey().");
    return { authorization: `Bearer ${this.apiKey}` };
  }

  // ------------------------------------------------------------------------------------------------
  // Rentals
  // ------------------------------------------------------------------------------------------------

  async createRental(quote: Quote, request: QuoteRequest, payer: Payer): Promise<ExecutionHandle> {
    if (payer.signTypedData && payer.kind === "wallet") return this.rentWithX402(quote, request, payer);
    return this.rentFromCredits(quote, request, payer);
  }

  private async rentWithX402(quote: Quote, request: QuoteRequest, payer: Payer): Promise<ExecutionHandle> {
    const body = this.rentalBody(request);
    const idempotencyKey = `meterra-${request.offer.nativeId}-${Date.now()}`;
    const first = await this.http.request({ method: "POST", path: "/api/v1/gpu/rentals", body, allow: [402] });
    if (first.status !== 402) throw new MarketplaceError("tensorgrid", "Expected a payment request", first.status, null, false);
    const accept = parse402(first.data, first.headers).find((a) => a.scheme === "exact");
    if (!accept) throw new MarketplaceError("tensorgrid", "No USDG exact payment option offered", 402, null, false);
    if (accept.amount > quote.total) {
      throw new MarketplaceError("tensorgrid", `Price rose from ${fromUnits(quote.total)} to ${fromUnits(accept.amount)} USDG`, 402, "price_changed", false);
    }
    const typedData = accept.extra.typed_data;
    assertUsdgAuthorization(typedData, { payTo: accept.payTo, amount: accept.amount, from: payer.address });
    const signature = await payer.signTypedData!(typedData);
    const paid = await this.http.request({
      method: "POST",
      path: "/api/v1/gpu/rentals",
      body,
      retrySafe: true,
      headers: {
        "x-payment": xPaymentHeader({
          signature,
          authorization: asRecord(asRecord(typedData).message),
          quoteToken: str(accept.extra.quote_token),
        }),
        "idempotency-key": idempotencyKey,
      },
    });
    const r = asRecord(paid.data);
    const id = str(r.job_id) ?? str(r.id);
    if (!id) throw new MarketplaceError("tensorgrid", "Rental answer has no job id", paid.status, null, false);
    return {
      marketplace: "tensorgrid",
      kind: "rental",
      nativeId: id,
      accessToken: str(r.rental_token) ?? undefined,
      startedAt: new Date().toISOString(),
    };
  }

  /**
   * Pays from TensorGrid credits. When the account is short, the shortfall is sent to TensorGrid's
   * deposit address through the payer (for a vault, an approved destination), and the rental waits
   * until the credits show up (TensorGrid credits a transfer after about 40 blocks).
   */
  private async rentFromCredits(quote: Quote, request: QuoteRequest, payer: Payer): Promise<ExecutionHandle> {
    const account = await this.getAccount();
    const have = account.available ?? 0n;
    if (have < quote.total) {
      if (!account.depositPayTo) throw new MarketplaceError("tensorgrid", "Account has no deposit address", null, null, false);
      await payer.transfer(account.depositPayTo, quote.total - have);
      await this.waitForCredits(quote.total);
    }
    const [cloud, instanceType, region] = request.offer.nativeId.split(":");
    const res = await this.http.request({
      method: "POST",
      path: "/api/v1/account/gpu/rentals",
      headers: this.authHeaders(),
      body: {
        instance_type: instanceType,
        cloud,
        region: region === "any" ? undefined : region,
        ssh_public_key: request.sshPublicKey,
        max_minutes: Math.ceil(request.durationMinutes),
        idle_stop_minutes: 30,
      },
    });
    const r = asRecord(res.data);
    const id = str(r.id) ?? str(r.job_id) ?? str(asRecord(r.rental).id);
    if (!id) throw new MarketplaceError("tensorgrid", "Rental answer has no id", res.status, null, false);
    return { marketplace: "tensorgrid", kind: "rental", nativeId: id, startedAt: new Date().toISOString() };
  }

  private async waitForCredits(needed: bigint, timeoutMs = 180_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const { available } = await this.getAccount();
      if ((available ?? 0n) >= needed) return;
      await new Promise((r) => setTimeout(r, 10_000));
    }
    throw new MarketplaceError("tensorgrid", "Credits did not arrive within 3 minutes. The transfer is on chain; try again shortly.", null, "credits_pending", true);
  }

  private rentalPath(handle: ExecutionHandle): { path: string; headers: Record<string, string> } {
    if (handle.accessToken) {
      return { path: `/api/v1/gpu/rentals/${encodeURIComponent(handle.nativeId)}`, headers: { "x-rental-token": handle.accessToken } };
    }
    return { path: `/api/v1/account/gpu/rentals/${encodeURIComponent(handle.nativeId)}`, headers: this.authHeaders() };
  }

  async getStatus(handle: ExecutionHandle): Promise<ExecutionStatus> {
    if (handle.kind === "job") return this.getJobStatus(handle);
    const { path, headers } = this.rentalPath(handle);
    const res = await this.http.request({ path, headers });
    return parseRentalStatus(res.data);
  }

  async stopJob(handle: ExecutionHandle): Promise<StopResult> {
    const { path, headers } = this.rentalPath(handle);
    const res = await this.http.request({ method: "DELETE", path, headers });
    const r = asRecord(res.data);
    const meter = asRecord(r.meter ?? asRecord(r.rental).meter);
    return {
      stopped: true,
      charged: readAmount(meter, [], ["charged_usdc"]),
      refunded: readAmount(meter, [], ["released_usdc"]),
      refundTo: "marketplace_credit",
      raw: res.data,
    };
  }

  async getRefundStatus(handle: ExecutionHandle) {
    const status = await this.getStatus(handle);
    const refund = asRecord(asRecord(status.raw).refund);
    const state = str(refund.state);
    return {
      state: state ? (state.startsWith("refunded") ? ("refunded" as const) : ("pending" as const)) : ("none" as const),
      amount: readAmount(refund, [], ["amount_usdg", "amount_usdc"]),
      to: state === "refunded_onchain" ? ("onchain" as const) : ("marketplace_credit" as const),
    };
  }

  // ------------------------------------------------------------------------------------------------
  // Pay-per-output jobs
  // ------------------------------------------------------------------------------------------------

  async submitJob(spec: JobSpec, payer: Payer): Promise<{ handle: ExecutionHandle; amount: bigint | null }> {
    const inputs = { prompt: spec.prompt, ...spec.params };
    if (payer.kind === "wallet" && payer.signTypedData) {
      const path = `/api/v1/x402/${encodeURIComponent(spec.model)}`;
      const body = { payer: payer.address, ...inputs };
      const first = await this.http.request({ method: "POST", path, body, allow: [402] });
      const accept = parse402(first.data, first.headers).find((a) => a.scheme === "exact");
      if (!accept) throw new MarketplaceError("tensorgrid", "No USDG exact payment option offered", first.status, null, false);
      if (spec.maxPrice !== undefined && accept.amount > spec.maxPrice) {
        throw new MarketplaceError("tensorgrid", `Job costs ${fromUnits(accept.amount)} USDG, above the ${fromUnits(spec.maxPrice)} USDG limit`, 402, "over_max_price", false);
      }
      const typedData = accept.extra.typed_data;
      assertUsdgAuthorization(typedData, { payTo: accept.payTo, amount: accept.amount, from: payer.address });
      const signature = await payer.signTypedData(typedData);
      const res = await this.http.request({
        method: "POST",
        path,
        body,
        retrySafe: true,
        allow: [422, 500],
        headers: {
          "x-payment": xPaymentHeader({ signature, authorization: asRecord(asRecord(typedData).message), quoteToken: str(accept.extra.quote_token) }),
          "idempotency-key": `meterra-${spec.model}-${Date.now()}`,
        },
      });
      const j = asRecord(res.data);
      const id = str(j.job_id) ?? str(j.id);
      if (!id) throw new MarketplaceError("tensorgrid", "Job answer has no id", res.status, null, false);
      return { handle: { marketplace: "tensorgrid", kind: "job", nativeId: id, startedAt: new Date().toISOString() }, amount: accept.amount };
    }
    const res = await this.http.request({
      method: "POST",
      path: "/api/v1/account/runs",
      headers: this.authHeaders(),
      body: { model: spec.model, ...inputs },
      allow: [422, 500],
    });
    const j = asRecord(res.data);
    const id = str(j.job_id) ?? str(j.id);
    if (!id) throw new MarketplaceError("tensorgrid", "Run answer has no id", res.status, null, false);
    return {
      handle: { marketplace: "tensorgrid", kind: "job", nativeId: id, startedAt: new Date().toISOString() },
      amount: readAmount(j, [], ["amount_usdc"]),
    };
  }

  async priceJob(spec: JobSpec): Promise<{ amount: bigint; payTo: Address }> {
    const res = await this.http.request({
      method: "POST",
      path: `/api/v1/x402/${encodeURIComponent(spec.model)}`,
      body: { prompt: spec.prompt, ...spec.params },
      allow: [402],
    });
    const accept = parse402(res.data, res.headers).find((a) => a.scheme === "exact");
    if (res.status !== 402 || !accept) throw new MarketplaceError("tensorgrid", "No price offered for this model", res.status, null, false);
    return { amount: accept.amount, payTo: accept.payTo };
  }

  private async getJobStatus(handle: ExecutionHandle): Promise<ExecutionStatus> {
    const res = await this.http.request({ path: `/api/v1/jobs/${encodeURIComponent(handle.nativeId)}` });
    const j = asRecord(res.data);
    const s = (str(j.status) ?? "").toLowerCase();
    const outputs = asArray(j.outputs);
    return {
      state: s === "completed" || s === "succeeded" ? "completed" : s.includes("refund") ? "refunded" : s === "failed" ? "failed" : s ? "running" : "unknown",
      billedSeconds: null,
      runtimeSeconds: num(j.runtime_seconds),
      charged: readAmount(j, [], ["amount_usdc"]),
      connect: null,
      endsAt: null,
      output: outputs.length ? { url: str(asRecord(outputs[0]).url) ?? undefined } : str(j.output_text) ? { text: str(j.output_text)! } : null,
      raw: res.data,
    };
  }

  async getPaymentStatus(handle: ExecutionHandle) {
    const status = await this.getStatus(handle);
    if (status.state === "refunded") return { state: "refunded" as const, detail: "Refunded as TensorGrid credit." };
    if (status.charged !== null) return { state: "settled" as const, detail: `Charged ${fromUnits(status.charged)} USDG.` };
    return { state: "pending" as const, detail: "Not charged yet." };
  }

  async getReceipt(handle: ExecutionHandle): Promise<MarketplaceReceipt> {
    const res = await this.http.request({ path: `/api/v1/receipts/${encodeURIComponent(handle.nativeId)}` });
    const r = asRecord(res.data);
    const receipt = asRecord(r.receipt ?? r);
    return {
      marketplace: "tensorgrid",
      nativeId: handle.nativeId,
      amount: readAmount(receipt, ["amount"], ["amount_usdc"]),
      billedSeconds: num(receipt.billed_seconds) ?? num(asRecord(receipt.meter).seconds),
      gpuLabel: str(receipt.gpu) ?? str(receipt.model),
      // TensorGrid anchors receipts on chain; Meterra records the anchor but does not re-check it here.
      signatureVerified: false,
      raw: res.data,
    };
  }

  async health(): Promise<ConnectorHealth> {
    return this.timedHealth("/api/v1/status", (data) => {
      const d = asRecord(data);
      const launch = asRecord(asRecord(d.components ?? d).gpu_launch);
      const st = str(launch.status);
      return st && st !== "operational" ? `GPU launch is ${st}` : null;
    });
  }
}

/** Reads an amount given either in base units (integer strings) or as a decimal USDG string or number. */
export function readAmount(o: Record<string, unknown>, unitKeys: string[], decimalKeys: string[]): bigint | null {
  for (const k of unitKeys) {
    const v = o[k];
    if (typeof v === "string" && /^\d+$/.test(v)) return BigInt(v);
    if (typeof v === "number" && Number.isInteger(v) && v >= 0) return BigInt(v);
  }
  for (const k of decimalKeys) {
    const v = o[k];
    if (typeof v === "string" && /^\d+(\.\d{1,6})?$/.test(v.trim())) return toUnits(v);
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) return usdToUnits(v);
  }
  return null;
}

export function parseRentalStatus(data: unknown): ExecutionStatus {
  const r = asRecord(asRecord(data).rental ?? data);
  const state = (str(r.state) ?? str(r.status) ?? "").toLowerCase();
  const meter = asRecord(r.meter);
  const connect = asRecord(r.connect);
  const mapped: ExecutionStatus["state"] =
    state === "creating" || state === "pending" ? "starting"
    : state === "active" || state === "running" ? "running"
    : state === "terminated" || state === "stopped" || state === "ended" ? "stopped"
    : state === "failed" ? "failed"
    : "unknown";
  return {
    state: mapped,
    billedSeconds: num(meter.seconds),
    runtimeSeconds: num(meter.seconds),
    charged: readAmount(meter, [], ["charged_usdc", "accrued_usdc"]),
    connect: str(connect.ssh) ? { ssh: str(connect.ssh)! } : null,
    endsAt: str(r.ends_at) ?? str(r.stops_at),
    output: null,
    raw: data,
  };
}
