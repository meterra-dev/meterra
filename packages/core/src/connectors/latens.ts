import type { Address, Hex } from "viem";
import { findGpu, normalizeGpu } from "../gpu.js";
import { MARKETPLACES } from "../marketplaces.js";
import { unitsToNumber, usdToUnits } from "../money.js";
import { feeFor } from "../fees.js";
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
} from "../types.js";
import { BaseConnector, HttpClient, MarketplaceError, asArray, asRecord, base64Json, num, str, type FetchLike, type Payer } from "./base.js";
import { readAmount } from "./tensorgrid.js";

const READY_REFUND_MINUTES = 30;

export const LATENS_CAPABILITIES: Capabilities = {
  offers: "supported",
  quote: "supported",
  availability: "supported",
  rental: "supported",
  job: "unsupported",
  status: "supported",
  stop: "supported",
  paymentStatus: "supported",
  receipt: "supported",
  refundStatus: "unverified",
  billing: "per_hour",
  paymentModels: ["transfer_tx"],
  vaultPayment: "unverified",
  exposure: "full_upfront",
  startRefundMinutes: READY_REFUND_MINUTES,
  refundTerms:
    "Rented in whole hours and paid in full before the machine starts. A GPU that is not ready within 30 minutes is refunded in full.",
  notes: [
    "Billing is in whole hours, so a 61-minute job pays for 2 hours.",
    "The payment is a USDG transfer from the buyer, proven to Latens by its transaction hash. Latens has not yet confirmed it accepts a transfer sent by a contract wallet such as a Meterra vault.",
    "Rentals come with Ed25519-signed compute receipts that can be checked offline.",
    "Supply comes from Vast.ai, Runpod, Vultr and other clouds; only some offers can be rented through the agent API.",
  ],
};

export interface LatensOptions {
  apiBase?: string;
  fetch?: FetchLike;
  timeoutMs?: number;
}

interface LatensOffer {
  id?: string;
  provider?: string;
  provider_offer_id?: string;
  gpu_model?: string;
  gpu_raw_name?: string;
  gpu_count?: number;
  vram_per_gpu_gb?: number;
  hourly_price_usd?: number;
  price_per_gpu_usd?: number;
  region?: string;
  country_code?: string | null;
  availability_status?: string;
  reliability_score?: number | null;
  crypto_rentable?: boolean;
  agent_executable?: boolean;
  is_stale?: boolean;
}

export class LatensConnector extends BaseConnector {
  readonly slug = "latens" as const;
  readonly capabilities = LATENS_CAPABILITIES;
  protected readonly http: HttpClient;

  constructor(options: LatensOptions = {}) {
    super();
    this.http = new HttpClient({
      baseUrl: options.apiBase ?? MARKETPLACES.latens.apiBase,
      marketplace: "latens",
      fetch: options.fetch,
      timeoutMs: options.timeoutMs,
    });
  }

  async getOffers(query: OfferQuery = {}): Promise<Offer[]> {
    const model = query.gpu ? (findGpu(query.gpu)?.key ?? query.gpu) : undefined;
    const perGpuCap =
      query.maxHourlyRate !== undefined ? unitsToNumber(query.maxHourlyRate) / Math.max(1, query.gpuCount ?? 1) : undefined;
    const res = await this.http.request({
      path: "/api/v1/agent/offers",
      query: {
        model,
        min_vram_gb: query.minVramGb,
        max_price_per_gpu_usd: perGpuCap !== undefined ? perGpuCap.toFixed(4) : undefined,
        gpu_count: query.gpuCount,
        available_only: "true",
        sort: "price_asc",
        limit: Math.min(query.limit ?? 100, 100),
      },
    });
    const body = asRecord(res.data);
    const list = asArray(body.data ?? body.offers);
    const fetchedAt = new Date().toISOString();
    return list.map((raw) => this.toOffer(raw as LatensOffer, fetchedAt)).filter((o): o is Offer => o !== null);
  }

  toOffer(o: LatensOffer, fetchedAt: string): Offer | null {
    const label = o.gpu_raw_name ?? o.gpu_model;
    const id = o.id ?? (o.provider && o.provider_offer_id ? `${o.provider}-${o.provider_offer_id}` : null);
    const price = num(o.hourly_price_usd);
    if (!label || !id || price === null || price <= 0) return null;
    const count = Math.max(1, Math.trunc(num(o.gpu_count) ?? 1));
    const hourly = usdToUnits(price);
    const availability =
      o.availability_status === "available" ? "available"
      : o.availability_status === "limited" || o.availability_status === "low" ? "limited"
      : o.availability_status === "unavailable" ? "unavailable"
      : "unknown";
    // The agent API rents only offers marked as payable on chain; older answers lack the flag, and
    // then only Vast.ai offers are treated as rentable, since that is the path Latens documents as live.
    const flag = o.crypto_rentable ?? o.agent_executable;
    const rentable = (flag ?? o.provider === "vast") && availability !== "unavailable" && o.is_stale !== true;
    return {
      id: `latens:${id}`,
      marketplace: "latens",
      nativeId: id,
      gpu: normalizeGpu(label),
      gpuLabel: label,
      gpuCount: count,
      vramGb: num(o.vram_per_gpu_gb),
      hourlyRate: hourly,
      hourlyRatePerGpu: num(o.price_per_gpu_usd) !== null ? usdToUnits(num(o.price_per_gpu_usd)!) : hourly / BigInt(count),
      pricingUnit: "hour",
      billing: "per_hour",
      availability,
      location: [o.region, o.country_code].filter(Boolean).join(", ") || null,
      startupMinutes: null,
      minDurationMinutes: 60,
      maxDurationMinutes: null,
      paymentModels: ["transfer_tx"],
      refundTerms: LATENS_CAPABILITIES.refundTerms,
      workloadTypes: ["ssh", "container"],
      rentable,
      notRentableReason: rentable ? null : o.is_stale ? "Listing data is stale" : "Not rentable through the agent API",
      provider: o.provider ?? null,
      fetchedAt,
    };
  }

  /** Whole hours Latens will bill for `minutes`. */
  static billedHours(minutes: number): number {
    return Math.max(1, Math.ceil(minutes / 60));
  }

  async getQuote(request: QuoteRequest): Promise<Quote> {
    if (!request.sshPublicKey) throw new Error("Latens rentals need an SSH public key.");
    const hours = LatensConnector.billedHours(request.durationMinutes);
    const ceiling = unitsToNumber(request.offer.hourlyRate) * hours * 1.1 + 1;
    const res = await this.http.request({
      method: "POST",
      path: "/api/v1/agent/execute",
      headers: { "x-latens-wallet": request.payer },
      body: {
        walletAddress: request.payer,
        offerId: request.offer.nativeId,
        gpuCount: request.offer.gpuCount,
        durationHours: hours,
        dockerImage: request.dockerImage,
        paymentAsset: "USDG",
        sshPublicKey: request.sshPublicKey,
        maxSpendUsd: Math.ceil(ceiling),
      },
      allow: [402],
    });
    const quote = asRecord(asRecord(res.data).quote);
    const total =
      (str(quote.paymentAmountRaw) && /^\d+$/.test(str(quote.paymentAmountRaw)!) ? BigInt(str(quote.paymentAmountRaw)!) : null) ??
      (num(quote.totalUsd) !== null ? usdToUnits(num(quote.totalUsd)!) : null);
    const payTo = str(quote.treasuryWallet) as Address | null;
    const id = str(quote.id);
    if (res.status !== 402 || total === null || !payTo || !id) {
      throw new MarketplaceError("latens", "Latens did not return a USDG payment quote", res.status, null, false);
    }
    if (str(quote.paymentAsset) && str(quote.paymentAsset) !== "USDG") {
      throw new MarketplaceError("latens", `Quote is in ${str(quote.paymentAsset)}, not USDG`, res.status, null, false);
    }
    return {
      offerId: request.offer.id,
      marketplace: "latens",
      total,
      hourlyRate: num(quote.hourlyPriceUsd) !== null ? usdToUnits(num(quote.hourlyPriceUsd)!) : request.offer.hourlyRate,
      billedMinutes: hours * 60,
      paymentModel: "transfer_tx",
      payTo,
      nativeQuoteId: id,
      expiresAt: str(quote.quoteExpiresAt),
      exposure: "full_upfront",
      refundTerms: LATENS_CAPABILITIES.refundTerms,
      meterraFee: feeFor(total),
      context: {
        platformFeeBps: num(quote.platformFeeBps),
        escrowContract: str(quote.escrowContract),
        rentalCode: str(quote.rentalCode),
      },
    };
  }

  /** Pays the quoted amount to Latens' treasury through `payer`, then hands Latens the transaction hash. */
  async createRental(quote: Quote, _request: QuoteRequest, payer: Payer): Promise<ExecutionHandle> {
    if (!quote.payTo || !quote.nativeQuoteId) throw new Error("Latens quote is missing its payment address or id.");
    if (quote.expiresAt && Date.parse(quote.expiresAt) < Date.now()) {
      throw new MarketplaceError("latens", "The Latens quote has expired; ask for a new one before paying.", null, "quote_expired", false);
    }
    const txHash: Hex = await payer.transfer(quote.payTo, quote.total);
    return this.settle(quote.nativeQuoteId, txHash, payer.address);
  }

  /** Second x402 step. Separate so a paid but unconfirmed rental can be retried without paying again. */
  async settle(quoteId: string, txHash: Hex, payer: Address): Promise<ExecutionHandle> {
    let lastError: unknown;
    // Latens verifies the transfer on chain, which can lag the transaction by a few blocks.
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const res = await this.http.request({
          method: "POST",
          path: "/api/v1/agent/execute",
          headers: { "x-payment": base64Json({ quoteId, txHash, payer }), "x-latens-wallet": payer },
          body: {},
          retrySafe: true,
        });
        const r = asRecord(res.data);
        const credentials = asRecord(r.credentials);
        const rental = asRecord(r.rental);
        const id = str(rental.id) ?? str(rental.rentalId) ?? str(r.rentalId);
        const token = str(credentials.rentalAccessToken);
        if (!id || !token) throw new MarketplaceError("latens", "Settlement answer is missing the rental id or token", res.status, null, false);
        return { marketplace: "latens", kind: "rental", nativeId: id, accessToken: token, startedAt: new Date().toISOString() };
      } catch (error) {
        lastError = error;
        const pending = error instanceof MarketplaceError && error.status === 400 && /confirm|pending|not found|receipt/i.test(error.message);
        if (!pending) throw error;
        await new Promise((r) => setTimeout(r, 5_000));
      }
    }
    throw lastError;
  }

  private auth(handle: ExecutionHandle): Record<string, string> {
    if (!handle.accessToken) throw new Error("This Latens rental has no access token.");
    return { authorization: `Bearer ${handle.accessToken.replace(/^Bearer\s+/i, "")}` };
  }

  async getStatus(handle: ExecutionHandle): Promise<ExecutionStatus> {
    const res = await this.http.request({ path: `/api/v1/agent/rentals/${encodeURIComponent(handle.nativeId)}`, headers: this.auth(handle) });
    const rental = asRecord(asRecord(res.data).rental);
    const s = (str(rental.status) ?? str(rental.state) ?? "").toLowerCase();
    const host = str(rental.sshHost) ?? str(asRecord(rental.ssh).host);
    const port = num(rental.sshPort) ?? num(asRecord(rental.ssh).port);
    const user = str(rental.sshUser) ?? "root";
    const started = str(rental.startedAt) ?? str(rental.readyAt);
    const ended = str(rental.endedAt) ?? str(rental.terminatedAt);
    const runtime = started ? Math.max(0, ((ended ? Date.parse(ended) : Date.now()) - Date.parse(started)) / 1000) : null;
    return {
      state:
        /provision|pending|creat|start/.test(s) ? "starting"
        : /run|active|ready|live/.test(s) ? "running"
        : /terminat|stop|end|complet/.test(s) ? "stopped"
        : /fail|error/.test(s) ? "failed"
        : /refund/.test(s) ? "refunded"
        : "unknown",
      billedSeconds: num(rental.durationHours) !== null ? num(rental.durationHours)! * 3600 : null,
      runtimeSeconds: runtime !== null && Number.isFinite(runtime) ? Math.round(runtime) : null,
      charged: num(rental.totalUsd) !== null ? usdToUnits(num(rental.totalUsd)!) : null,
      connect: host ? { ssh: `ssh -p ${port ?? 22} ${user}@${host}` } : null,
      endsAt: str(rental.expiresAt) ?? str(rental.endsAt),
      output: null,
      raw: res.data,
    };
  }

  async stopJob(handle: ExecutionHandle): Promise<StopResult> {
    const res = await this.http.request({
      method: "DELETE",
      path: `/api/v1/agent/rentals/${encodeURIComponent(handle.nativeId)}`,
      headers: this.auth(handle),
    });
    // Latens bills whole hours up front; stopping early does not by itself return money.
    return { stopped: true, charged: null, refunded: null, refundTo: "none", raw: res.data };
  }

  async getPaymentStatus(handle: ExecutionHandle) {
    const status = await this.getStatus(handle);
    if (status.state === "refunded") return { state: "refunded" as const, detail: "Latens reports the rental as refunded." };
    return { state: "settled" as const, detail: "Latens rentals are paid in full before they start." };
  }

  async getReceipt(handle: ExecutionHandle): Promise<MarketplaceReceipt> {
    const res = await this.http.request({
      path: `/api/v1/agent/rentals/${encodeURIComponent(handle.nativeId)}/receipt`,
      headers: this.auth(handle),
    });
    const r = asRecord(res.data);
    const receipt = asRecord(r.receipt);
    const verification = asRecord(r.verification);
    const fields = asRecord(receipt.fields ?? receipt.payload ?? receipt);
    const amount = readAmount(fields, ["paymentAmountRaw"], ["totalUsd", "amountUsd"]);
    return {
      marketplace: "latens",
      nativeId: handle.nativeId,
      amount,
      billedSeconds: num(fields.durationHours) !== null ? num(fields.durationHours)! * 3600 : num(fields.billedSeconds),
      gpuLabel: str(fields.gpuModel),
      signatureVerified: verification.valid === true,
      raw: res.data,
    };
  }

  async health(): Promise<ConnectorHealth> {
    return this.timedHealth("/api/v1/agent/status", (data) => {
      const d = asRecord(data);
      const summary = asRecord(d.summary);
      const offers = num(summary.filteredOffers) ?? num(summary.totalOffers);
      return offers === 0 ? "No offers available" : null;
    });
  }
}

