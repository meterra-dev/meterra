import type { Address, Hex } from "viem";
import type { MarketplaceSlug } from "../marketplaces";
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

// ---------------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------------

/** A marketplace refused or failed a request. `code` is the marketplace's own error code when it sent one. */
export class MarketplaceError extends Error {
  constructor(
    readonly marketplace: MarketplaceSlug,
    message: string,
    readonly status: number | null,
    readonly code: string | null,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "MarketplaceError";
  }
}

/** The marketplace does not offer this operation, or Meterra has not verified it yet. */
export class UnsupportedOperationError extends Error {
  constructor(
    readonly marketplace: MarketplaceSlug,
    readonly operation: string,
    readonly reason: string,
  ) {
    super(`${marketplace} does not support ${operation}: ${reason}`);
    this.name = "UnsupportedOperationError";
  }
}

// ---------------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------------

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HttpOptions {
  baseUrl: string;
  marketplace: MarketplaceSlug;
  fetch?: FetchLike;
  timeoutMs?: number;
  /** Extra attempts after the first, for network errors, 429 and 5xx on safe requests. */
  retries?: number;
  /** First backoff delay; doubles each attempt. */
  backoffMs?: number;
  userAgent?: string;
}

export interface HttpRequest {
  method?: "GET" | "POST" | "DELETE" | "PUT" | "PATCH";
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  /** Statuses that are expected answers rather than errors, e.g. 402 for an x402 quote. */
  allow?: number[];
  /** POSTs that are safe to repeat (idempotent with a key). GETs always are. */
  retrySafe?: boolean;
}

export interface HttpResponse<T = unknown> {
  status: number;
  headers: Headers;
  data: T;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class HttpClient {
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly backoffMs: number;

  constructor(private readonly options: HttpOptions) {
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 12_000;
    this.retries = options.retries ?? 2;
    this.backoffMs = options.backoffMs ?? 300;
  }

  url(path: string, query?: HttpRequest["query"]): string {
    const url = new URL(path, this.options.baseUrl);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    }
    return url.toString();
  }

  async request<T = unknown>(req: HttpRequest): Promise<HttpResponse<T>> {
    const method = req.method ?? "GET";
    const safe = method === "GET" || req.retrySafe === true;
    const url = this.url(req.path, req.query);
    const headers: Record<string, string> = {
      accept: "application/json",
      "user-agent": this.options.userAgent ?? "meterra/0.1 (+https://github.com/meterra-dev/meterra)",
      ...req.headers,
    };
    let body: string | undefined;
    if (req.body !== undefined) {
      body = JSON.stringify(req.body);
      headers["content-type"] = "application/json";
    }

    let lastError: unknown;
    for (let attempt = 0; attempt <= (safe ? this.retries : 0); attempt++) {
      if (attempt > 0) await sleep(this.backoffMs * 2 ** (attempt - 1));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await this.fetchImpl(url, { method, headers, body, signal: controller.signal });
        const text = await res.text();
        let data: unknown = null;
        if (text) {
          try {
            data = JSON.parse(text);
          } catch {
            data = text;
          }
        }
        if (res.ok || req.allow?.includes(res.status)) {
          return { status: res.status, headers: res.headers, data: data as T };
        }
        const retryable = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
        const error = new MarketplaceError(
          this.options.marketplace,
          describeError(data, res.status),
          res.status,
          errorCode(data),
          retryable,
        );
        if (retryable && safe && attempt < this.retries) {
          const retryAfter = Number(res.headers.get("retry-after"));
          if (Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 5) await sleep(retryAfter * 1000);
          lastError = error;
          continue;
        }
        throw error;
      } catch (error) {
        if (error instanceof MarketplaceError) throw error;
        const aborted = error instanceof Error && error.name === "AbortError";
        lastError = new MarketplaceError(
          this.options.marketplace,
          aborted ? `No answer within ${this.timeoutMs} ms` : `Network error: ${(error as Error)?.message ?? error}`,
          null,
          aborted ? "timeout" : "network_error",
          true,
        );
        if (!safe) throw lastError;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError;
  }
}

function errorCode(data: unknown): string | null {
  if (data && typeof data === "object") {
    const o = data as Record<string, unknown>;
    for (const k of ["error", "code", "error_code"]) {
      if (typeof o[k] === "string") return o[k] as string;
    }
  }
  return null;
}

function describeError(data: unknown, status: number): string {
  if (data && typeof data === "object") {
    const o = data as Record<string, unknown>;
    const msg = o.message ?? o.detail ?? o.error_description ?? o.error;
    if (typeof msg === "string" && msg) return `${status}: ${msg}`;
  }
  if (typeof data === "string" && data.length < 300) return `${status}: ${data}`;
  return `HTTP ${status}`;
}

// ---------------------------------------------------------------------------------------------------
// Payer
// ---------------------------------------------------------------------------------------------------

/**
 * The party paying a marketplace. For a Meterra vault, `transfer` is `vault.pay(jobId, amount)` and
 * `signMessage` approves the message on chain for ERC-1271. A vault cannot sign EIP-3009 typed data,
 * so `signTypedData` is absent and x402 `exact` needs a separate payer wallet.
 */
export interface Payer {
  address: Address;
  kind: "vault" | "wallet";
  transfer(to: Address, amount: bigint): Promise<Hex>;
  signMessage(message: string): Promise<Hex>;
  signTypedData?(typedData: unknown): Promise<Hex>;
}

/** Generic workload for marketplaces that run jobs rather than rent machines. */
export interface JobSpec {
  kind: "image" | "text" | "embed";
  model: string;
  prompt?: string;
  texts?: string[];
  params?: Record<string, unknown>;
  /** Highest price the agent accepts for this job, in USDG base units. */
  maxPrice?: bigint;
}

// ---------------------------------------------------------------------------------------------------
// Connector
// ---------------------------------------------------------------------------------------------------

/** The common interface every marketplace connector implements (brief section 7.4). */
export interface Connector {
  readonly slug: MarketplaceSlug;
  readonly capabilities: Capabilities;
  getOffers(query: OfferQuery): Promise<Offer[]>;
  getQuote(request: QuoteRequest): Promise<Quote>;
  checkAvailability(offer: Offer): Promise<{ available: boolean; detail: string }>;
  /** Pays through `payer` and starts the rental. */
  createRental(quote: Quote, request: QuoteRequest, payer: Payer): Promise<ExecutionHandle>;
  submitJob(spec: JobSpec, payer: Payer): Promise<{ handle: ExecutionHandle; amount: bigint | null }>;
  /** Exact price of a job before paying, from the marketplace's 402 answer. */
  priceJob?(spec: JobSpec): Promise<{ amount: bigint; payTo: Address }>;
  getStatus(handle: ExecutionHandle): Promise<ExecutionStatus>;
  stopJob(handle: ExecutionHandle): Promise<StopResult>;
  getPaymentStatus(handle: ExecutionHandle): Promise<{ state: "pending" | "settled" | "refunded" | "unknown"; detail: string }>;
  getReceipt(handle: ExecutionHandle): Promise<MarketplaceReceipt>;
  getRefundStatus(handle: ExecutionHandle): Promise<{ state: "none" | "pending" | "refunded" | "unknown"; amount: bigint | null; to: StopResult["refundTo"] }>;
  health(): Promise<ConnectorHealth>;
}

/** Shared plumbing. Operations a marketplace lacks throw UnsupportedOperationError with the reason. */
export abstract class BaseConnector implements Connector {
  abstract readonly slug: MarketplaceSlug;
  abstract readonly capabilities: Capabilities;
  protected abstract readonly http: HttpClient;

  abstract getOffers(query: OfferQuery): Promise<Offer[]>;
  abstract health(): Promise<ConnectorHealth>;

  protected unsupported(operation: string, reason: string): never {
    throw new UnsupportedOperationError(this.slug, operation, reason);
  }

  async getQuote(_request: QuoteRequest): Promise<Quote> {
    return this.unsupported("get_quote", "no quote endpoint");
  }

  async checkAvailability(offer: Offer): Promise<{ available: boolean; detail: string }> {
    const fresh = await this.getOffers({ gpu: offer.gpu.key, limit: 200 });
    const match = fresh.find((o) => o.nativeId === offer.nativeId);
    if (!match) return { available: false, detail: "The offer is no longer listed." };
    if (!match.rentable) return { available: false, detail: match.notRentableReason ?? "Not rentable right now." };
    return { available: match.availability !== "unavailable", detail: `Listed as ${match.availability}.` };
  }

  async createRental(_quote: Quote, _request: QuoteRequest, _payer: Payer): Promise<ExecutionHandle> {
    return this.unsupported("create_rental", "this marketplace does not rent machines");
  }

  async submitJob(_spec: JobSpec, _payer: Payer): Promise<{ handle: ExecutionHandle; amount: bigint | null }> {
    return this.unsupported("submit_job", "this marketplace does not run jobs");
  }

  async getStatus(_handle: ExecutionHandle): Promise<ExecutionStatus> {
    return this.unsupported("get_status", "no status endpoint");
  }

  async stopJob(_handle: ExecutionHandle): Promise<StopResult> {
    return this.unsupported("stop_job", "no stop endpoint");
  }

  async getPaymentStatus(_handle: ExecutionHandle): Promise<{ state: "pending" | "settled" | "refunded" | "unknown"; detail: string }> {
    return { state: "unknown", detail: "This marketplace does not report payment status separately." };
  }

  async getReceipt(_handle: ExecutionHandle): Promise<MarketplaceReceipt> {
    return this.unsupported("get_receipt", "no receipt endpoint");
  }

  async getRefundStatus(_handle: ExecutionHandle): Promise<{ state: "none" | "pending" | "refunded" | "unknown"; amount: bigint | null; to: StopResult["refundTo"] }> {
    return { state: "unknown", amount: null, to: "unknown" };
  }

  protected async timedHealth(path: string, check: (data: unknown) => string | null): Promise<ConnectorHealth> {
    const started = Date.now();
    try {
      const res = await this.http.request({ path });
      const problem = check(res.data);
      return {
        marketplace: this.slug,
        ok: problem === null,
        latencyMs: Date.now() - started,
        checkedAt: new Date().toISOString(),
        detail: problem ?? "Responding",
      };
    } catch (error) {
      return {
        marketplace: this.slug,
        ok: false,
        latencyMs: Date.now() - started,
        checkedAt: new Date().toISOString(),
        detail: (error as Error).message,
      };
    }
  }
}

// ---------------------------------------------------------------------------------------------------
// Small parsing helpers shared by connectors
// ---------------------------------------------------------------------------------------------------

export const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Join location parts once each: ("Washington, US", "US") becomes "Washington, US". */
export function joinLocation(...parts: (string | null | undefined)[]): string | null {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    for (const piece of (part ?? "").split(",")) {
      const t = piece.trim();
      if (!t || seen.has(t.toLowerCase())) continue;
      seen.add(t.toLowerCase());
      out.push(t);
    }
  }
  return out.length ? out.join(", ") : null;
}

export function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

export function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

export function base64Json(value: unknown): string {
  const json = JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  return typeof Buffer !== "undefined" ? Buffer.from(json, "utf8").toString("base64") : btoa(json);
}

export function fromBase64Json(value: string): unknown {
  const json = typeof Buffer !== "undefined" ? Buffer.from(value, "base64").toString("utf8") : atob(value);
  return JSON.parse(json);
}
