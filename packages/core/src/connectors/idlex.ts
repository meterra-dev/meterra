import { sha256, toBytes, type Hex } from "viem";
import { normalizeGpu } from "../gpu.js";
import { MARKETPLACES } from "../marketplaces.js";
import { fromUnits } from "../money.js";
import { feeFor } from "../fees.js";
import type {
  Capabilities,
  ConnectorHealth,
  ExecutionHandle,
  ExecutionStatus,
  Offer,
  OfferQuery,
  Quote,
  QuoteRequest,
  StopResult,
} from "../types.js";
import { BaseConnector, HttpClient, MarketplaceError, asArray, asRecord, num, str, type FetchLike, type JobSpec, type Payer } from "./base.js";
import { assertUsdgAuthorization, parse402, xPaymentHeader } from "./x402.js";

export const IDLEX_CAPABILITIES: Capabilities = {
  offers: "supported",
  quote: "supported",
  availability: "supported",
  rental: "unverified",
  job: "supported",
  status: "supported",
  stop: "supported",
  paymentStatus: "supported",
  receipt: "unverified",
  refundStatus: "supported",
  billing: "per_job",
  paymentModels: ["x402_exact", "prepaid_credits"],
  vaultPayment: "unverified",
  exposure: "after_verification",
  startRefundMinutes: null,
  refundTerms:
    "Jobs are charged only after the result is checked. A job that fails, times out or is disputed is never charged. Rented GPUs are charged only for the time the node was online.",
  notes: [
    "idlex runs AI jobs (image, text, embeddings) through its API. A rented GPU runs only your idlex jobs; it gives no SSH access.",
    "Per-job x402 payments need a wallet that can sign EIP-3009, so they use a payer wallet rather than the vault.",
    "GPU bookings are paid from Compute Pass credits held by a signing key. How a contract wallet tops up a Compute Pass is not documented yet.",
    "During Meterra's first review the scheduler looked degraded and only two rental nodes were listed. Check health before relying on it.",
  ],
};

/** List prices per job in USDG base units, from idlex's published price list. */
export const IDLEX_JOB_PRICES: Record<string, { kind: JobSpec["kind"]; price: bigint; unit: string }> = {
  sd15: { kind: "image", price: 4_000n, unit: "512x512 image, 20 steps" },
  sdxl: { kind: "image", price: 12_000n, unit: "1024x1024 image, 25 steps" },
  "flux-schnell": { kind: "image", price: 4_000n, unit: "1024x1024 image, 4 steps" },
  "qwen2.5-3b": { kind: "text", price: 2_000n, unit: "1,000 tokens" },
  "qwen2.5-7b": { kind: "text", price: 4_000n, unit: "1,000 tokens" },
  "qwen2.5-14b": { kind: "text", price: 8_000n, unit: "1,000 tokens" },
};

export interface IdlexOptions {
  apiBase?: string;
  /** idlex builder API key (idx_...), for jobs paid from Compute Pass credits. */
  apiKey?: string;
  fetch?: FetchLike;
  timeoutMs?: number;
}

interface IdlexNode {
  node?: string;
  gpu?: string;
  vramMb?: number;
  caps?: string[];
  ratePerHour?: number | string;
  jobs?: number;
  online?: boolean;
  bookedUntil?: string | null;
  msPerJob?: number;
  uptime?: number;
}

export class IdlexConnector extends BaseConnector {
  readonly slug = "idlex" as const;
  readonly capabilities = IDLEX_CAPABILITIES;
  protected readonly http: HttpClient;
  private readonly apiKey: string | undefined;

  constructor(options: IdlexOptions = {}) {
    super();
    this.http = new HttpClient({
      baseUrl: options.apiBase ?? MARKETPLACES.idlex.apiBase,
      marketplace: "idlex",
      fetch: options.fetch,
      timeoutMs: options.timeoutMs,
    });
    this.apiKey = options.apiKey;
  }

  async getOffers(query: OfferQuery = {}): Promise<Offer[]> {
    const res = await this.http.request({ path: "/api/network/rentals/nodes" });
    const body = asRecord(res.data);
    const rules = asRecord(body.rules);
    const maxHours = num(rules.maxHours) ?? 24;
    const fetchedAt = new Date().toISOString();
    let offers = asArray(body.nodes)
      .map((n) => this.toOffer(n as IdlexNode, fetchedAt, maxHours))
      .filter((o): o is Offer => o !== null);
    if (query.gpu) offers = offers.filter((o) => o.gpu.key.toUpperCase() === normalizeGpu(query.gpu!).key.toUpperCase());
    if (query.maxHourlyRate !== undefined) offers = offers.filter((o) => o.hourlyRate <= query.maxHourlyRate!);
    if (query.minVramGb !== undefined) offers = offers.filter((o) => (o.vramGb ?? 0) >= query.minVramGb!);
    return offers.slice(0, query.limit ?? 100);
  }

  toOffer(n: IdlexNode, fetchedAt: string, maxHours = 24): Offer | null {
    if (!n.node || !n.gpu) return null;
    const rate = typeof n.ratePerHour === "string" && /^\d+$/.test(n.ratePerHour) ? BigInt(n.ratePerHour) : num(n.ratePerHour) !== null ? BigInt(Math.round(num(n.ratePerHour)!)) : null;
    if (rate === null || rate <= 0n) return null;
    const online = n.online === true;
    const booked = !!n.bookedUntil && Date.parse(n.bookedUntil) > Date.now();
    const uptime = num(n.uptime);
    return {
      id: `idlex:${n.node}`,
      marketplace: "idlex",
      nativeId: n.node,
      gpu: normalizeGpu(n.gpu),
      gpuLabel: n.gpu,
      gpuCount: 1,
      vramGb: num(n.vramMb) !== null ? Math.round(num(n.vramMb)! / 1024) : null,
      hourlyRate: rate,
      hourlyRatePerGpu: rate,
      pricingUnit: "hour",
      billing: "per_hour",
      availability: !online ? "unavailable" : booked ? "unavailable" : uptime !== null && uptime < 0.5 ? "limited" : "available",
      location: null,
      startupMinutes: null,
      minDurationMinutes: 60,
      maxDurationMinutes: maxHours * 60,
      paymentModels: ["prepaid_credits"],
      refundTerms: IDLEX_CAPABILITIES.refundTerms,
      workloadTypes: ["api_job"],
      rentable: online && !booked,
      notRentableReason: !online ? "Node is offline" : booked ? "Node is booked" : null,
      provider: "idlex community GPU",
      fetchedAt,
    };
  }

  async getQuote(request: QuoteRequest): Promise<Quote> {
    const hours = Math.min(24, Math.max(1, Math.ceil(request.durationMinutes / 60)));
    const total = request.offer.hourlyRate * BigInt(hours);
    return {
      offerId: request.offer.id,
      marketplace: "idlex",
      total,
      hourlyRate: request.offer.hourlyRate,
      billedMinutes: hours * 60,
      paymentModel: "prepaid_credits",
      payTo: null,
      nativeQuoteId: null,
      expiresAt: null,
      exposure: "held_then_metered",
      refundTerms: IDLEX_CAPABILITIES.refundTerms,
      meterraFee: feeFor(total),
      context: { note: "idlex holds rate times hours from Compute Pass credits and charges only online time." },
    };
  }

  // ------------------------------------------------------------------------------------------------
  // Jobs
  // ------------------------------------------------------------------------------------------------

  static toIdlexSpec(spec: JobSpec): Record<string, unknown> {
    const p = spec.params ?? {};
    if (spec.kind === "image") {
      return {
        kind: "image",
        params: {
          model: spec.model,
          prompt: spec.prompt ?? "",
          negative: (p.negative as string) ?? "",
          width: (p.width as number) ?? 512,
          height: (p.height as number) ?? 512,
          steps: (p.steps as number) ?? 20,
          guidance: (p.guidance as number) ?? 7,
          seed: (p.seed as number) ?? Math.floor(Math.random() * 2 ** 32),
        },
      };
    }
    if (spec.kind === "text") {
      return {
        kind: "text",
        params: { model: spec.model, prompt: spec.prompt ?? "", system: (p.system as string) ?? "", maxTokens: (p.maxTokens as number) ?? 256 },
      };
    }
    return { kind: "embed", params: { model: spec.model, texts: spec.texts ?? [], mode: (p.mode as string) ?? "document" } };
  }

  async submitJob(spec: JobSpec, payer: Payer): Promise<{ handle: ExecutionHandle; amount: bigint | null }> {
    const body = {
      spec: IdlexConnector.toIdlexSpec(spec),
      prefer: "cheapest",
      ...(spec.maxPrice !== undefined ? { maxPrice: Number(spec.maxPrice) } : {}),
    };
    if (this.apiKey) {
      const res = await this.http.request({
        method: "POST",
        path: "/api/network/jobs",
        headers: { authorization: `Bearer ${this.apiKey}` },
        body,
      });
      const r = asRecord(res.data);
      const id = str(r.jobId) ?? str(r.id);
      if (!id) throw new MarketplaceError("idlex", "Job answer has no id", res.status, null, false);
      const credits = str(r.credits) ?? (num(r.credits) !== null ? String(num(r.credits)) : null);
      return { handle: this.jobHandle(id), amount: credits && /^\d+$/.test(credits) ? BigInt(credits) : null };
    }
    if (payer.kind !== "wallet" || !payer.signTypedData) {
      return this.unsupported(
        "submit_job",
        "a vault cannot sign an x402 payment. Set an idlex API key paid from Compute Pass credits, or use a payer wallet.",
      );
    }
    const first = await this.http.request({ method: "POST", path: "/api/network/x402/jobs", body, allow: [402] });
    const accept = parse402(first.data, first.headers).find((a) => a.scheme === "exact");
    if (!accept) throw new MarketplaceError("idlex", "No USDG exact payment option offered", first.status, null, false);
    if (spec.maxPrice !== undefined && accept.amount > spec.maxPrice) {
      throw new MarketplaceError("idlex", `Job costs ${fromUnits(accept.amount)} USDG, above the ${fromUnits(spec.maxPrice)} USDG limit`, 402, "over_max_price", false);
    }
    const typedData = accept.extra.typed_data ?? buildTransferAuthorization(payer.address, accept.payTo, accept.amount);
    assertUsdgAuthorization(typedData, { payTo: accept.payTo, amount: accept.amount, from: payer.address });
    const signature = await payer.signTypedData(typedData);
    const res = await this.http.request({
      method: "POST",
      path: "/api/network/x402/jobs",
      body,
      retrySafe: true,
      headers: {
        "x-payment": xPaymentHeader({ signature, authorization: asRecord(asRecord(typedData).message), quoteToken: str(accept.extra.quote_token) }),
      },
    });
    const r = asRecord(res.data);
    const id = str(r.jobId) ?? str(r.id);
    if (!id) throw new MarketplaceError("idlex", "Job answer has no id", res.status, null, false);
    return { handle: this.jobHandle(id), amount: accept.amount };
  }

  async priceJob(spec: JobSpec): Promise<{ amount: bigint; payTo: Hex }> {
    const body = { spec: IdlexConnector.toIdlexSpec(spec), prefer: "cheapest" };
    const res = await this.http.request({ method: "POST", path: "/api/network/x402/jobs", body, allow: [402] });
    const accept = parse402(res.data, res.headers).find((a) => a.scheme === "exact");
    if (res.status !== 402 || !accept) throw new MarketplaceError("idlex", "No price offered for this job", res.status, null, false);
    return { amount: accept.amount, payTo: accept.payTo };
  }

  private jobHandle(id: string): ExecutionHandle {
    return { marketplace: "idlex", kind: "job", nativeId: id, startedAt: new Date().toISOString() };
  }

  async getStatus(handle: ExecutionHandle): Promise<ExecutionStatus> {
    if (handle.kind === "rental") {
      const res = await this.http.request({ path: `/api/network/rentals/${encodeURIComponent(handle.nativeId)}` });
      const r = asRecord(res.data);
      const s = (str(r.status) ?? str(r.state) ?? "").toLowerCase();
      const online = num(r.onlineSeconds) ?? num(r.online_seconds);
      return {
        state: /end|done|complet/.test(s) ? "stopped" : /active|run|book/.test(s) ? "running" : s ? "pending" : "unknown",
        billedSeconds: online,
        runtimeSeconds: online,
        charged: typeof r.charged === "string" && /^\d+$/.test(r.charged) ? BigInt(r.charged) : num(r.charged) !== null ? BigInt(Math.round(num(r.charged)!)) : null,
        connect: null,
        endsAt: str(r.endsAt),
        output: null,
        raw: res.data,
      };
    }
    const res = await this.http.request({ path: `/api/network/jobs/${encodeURIComponent(handle.nativeId)}` });
    return parseIdlexJob(res.data, MARKETPLACES.idlex.apiBase);
  }

  async stopJob(handle: ExecutionHandle): Promise<StopResult> {
    if (handle.kind === "job") return this.unsupported("stop_job", "idlex jobs cannot be cancelled once queued; a failed job is not charged");
    return this.unsupported("stop_job", "ending an idlex booking needs the booking's signing key");
  }

  async getPaymentStatus(handle: ExecutionHandle) {
    const status = await this.getStatus(handle);
    const payment = asRecord(asRecord(status.raw).payment);
    const st = str(payment.state);
    if (status.state === "refunded" || status.state === "failed") return { state: "refunded" as const, detail: "Not charged: the job failed, was disputed or refunded." };
    if (st === "settled") return { state: "settled" as const, detail: "Charged after the result was verified." };
    return { state: "pending" as const, detail: "Charged only once the result is verified." };
  }

  async getRefundStatus(handle: ExecutionHandle) {
    const status = await this.getStatus(handle);
    if (status.state === "refunded" || status.state === "failed") return { state: "refunded" as const, amount: null, to: "none" as const };
    return { state: "none" as const, amount: null, to: "none" as const };
  }

  async health(): Promise<ConnectorHealth> {
    return this.timedHealth("/api/network/rentals/nodes", (data) => {
      const nodes = asArray(asRecord(data).nodes);
      const online = nodes.filter((n) => asRecord(n).online === true).length;
      return online === 0 ? "No GPU node online" : null;
    });
  }
}

export function parseIdlexJob(data: unknown, base: string): ExecutionStatus {
  const j = asRecord(data);
  const s = (str(j.status) ?? "").toLowerCase();
  const outputUrl = str(j.output_url);
  return {
    state:
      s === "queued" ? "pending"
      : s === "running" ? "running"
      : s === "verifying" ? "verifying"
      : s === "verified" || s === "settled" ? "completed"
      : s === "refunded" || s === "disputed" ? "refunded"
      : s === "failed" ? "failed"
      : "unknown",
    billedSeconds: null,
    runtimeSeconds: num(j.gpu_ms) !== null ? num(j.gpu_ms)! / 1000 : num(j.ms) !== null ? num(j.ms)! / 1000 : null,
    charged: null,
    connect: null,
    endsAt: null,
    output: outputUrl || str(j.output_text) ? { url: outputUrl ? (outputUrl.startsWith("http") ? outputUrl : base + outputUrl) : undefined, text: str(j.output_text) ?? undefined } : null,
    raw: data,
  };
}

/** EIP-3009 typed data for a USDG authorization, used when a 402 does not include its own typed data. */
export function buildTransferAuthorization(from: Hex, to: Hex, value: bigint, validForSeconds = 600) {
  const now = Math.floor(Date.now() / 1000);
  const nonce = sha256(toBytes(`${from}:${to}:${value}:${now}:${Math.random()}`));
  return {
    domain: { name: "Global Dollar", version: "1", chainId: 4663, verifyingContract: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" },
    primaryType: "TransferWithAuthorization",
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    message: { from, to, value: value.toString(), validAfter: "0", validBefore: String(now + validForSeconds), nonce },
  };
}
