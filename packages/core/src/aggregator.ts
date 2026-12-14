import { findGpu, normalizeGpu } from "./gpu.js";
import type { MarketplaceSlug } from "./marketplaces.js";
import type { Connector } from "./connectors/base.js";
import { TensorGridConnector, type TensorGridOptions } from "./connectors/tensorgrid.js";
import { LatensConnector, type LatensOptions } from "./connectors/latens.js";
import { IdlexConnector, type IdlexOptions } from "./connectors/idlex.js";
import type { ConnectorHealth, Offer, OfferQuery } from "./types.js";

export interface SourceReport {
  marketplace: MarketplaceSlug;
  ok: boolean;
  count: number;
  latencyMs: number;
  error: string | null;
}

export interface AggregateResult {
  offers: Offer[];
  sources: SourceReport[];
  fetchedAt: string;
}

export interface AggregatorOptions {
  /** Longest wait for any one marketplace; a slow one is reported, never allowed to block the rest. */
  timeoutMs?: number;
}

/**
 * Reads offers from every connector at once. Each marketplace is isolated: a failure or a timeout in
 * one is reported in `sources` and the others still answer.
 */
export class Aggregator {
  private readonly byId: Map<MarketplaceSlug, Connector>;
  private readonly timeoutMs: number;

  constructor(
    readonly connectors: Connector[],
    options: AggregatorOptions = {},
  ) {
    this.byId = new Map(connectors.map((c) => [c.slug, c]));
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  connector(slug: MarketplaceSlug): Connector {
    const c = this.byId.get(slug);
    if (!c) throw new Error(`No connector for ${slug}`);
    return c;
  }

  async getOffers(query: OfferQuery = {}): Promise<AggregateResult> {
    const targets = this.connectors.filter((c) => !query.marketplaces || query.marketplaces.includes(c.slug));
    const settled = await Promise.all(
      targets.map(async (c) => {
        const started = Date.now();
        try {
          const offers = await withTimeout(c.getOffers({ ...query, limit: Math.max(query.limit ?? 50, 100) }), this.timeoutMs, c.slug);
          return { report: { marketplace: c.slug, ok: true, count: offers.length, latencyMs: Date.now() - started, error: null }, offers };
        } catch (error) {
          return {
            report: { marketplace: c.slug, ok: false, count: 0, latencyMs: Date.now() - started, error: (error as Error).message },
            offers: [] as Offer[],
          };
        }
      }),
    );
    const seen = new Set<string>();
    const merged: Offer[] = [];
    for (const { offers } of settled) {
      for (const o of filterOffers(offers, query)) {
        if (seen.has(o.id)) continue;
        seen.add(o.id);
        merged.push(o);
      }
    }
    merged.sort(compareOffers);
    return {
      offers: merged.slice(0, query.limit ?? 50),
      sources: settled.map((s) => s.report),
      fetchedAt: new Date().toISOString(),
    };
  }

  async health(): Promise<ConnectorHealth[]> {
    return Promise.all(
      this.connectors.map(async (c) => {
        try {
          return await withTimeout(c.health(), this.timeoutMs, c.slug);
        } catch (error) {
          return { marketplace: c.slug, ok: false, latencyMs: null, checkedAt: new Date().toISOString(), detail: (error as Error).message };
        }
      }),
    );
  }
}

/** Applies the query filters on Meterra's side too, since not every marketplace supports each filter. */
export function filterOffers(offers: Offer[], query: OfferQuery): Offer[] {
  const wanted = query.gpu ? (findGpu(query.gpu)?.key ?? normalizeGpu(query.gpu).key).toUpperCase() : null;
  return offers.filter((o) => {
    if (wanted && o.gpu.key.toUpperCase() !== wanted) return false;
    if (query.maxHourlyRate !== undefined && o.hourlyRate > query.maxHourlyRate) return false;
    if (query.minVramGb !== undefined && (o.vramGb ?? 0) < query.minVramGb) return false;
    if (query.gpuCount !== undefined && o.gpuCount !== query.gpuCount) return false;
    if (query.rentableOnly && !o.rentable) return false;
    return true;
  });
}

const AVAILABILITY_RANK: Record<Offer["availability"], number> = { available: 0, limited: 1, unknown: 2, unavailable: 3 };

/** Rentable first, then cheapest per GPU hour, then better availability, then marketplace name for a stable order. */
export function compareOffers(a: Offer, b: Offer): number {
  if (a.rentable !== b.rentable) return a.rentable ? -1 : 1;
  if (a.hourlyRatePerGpu !== b.hourlyRatePerGpu) return a.hourlyRatePerGpu < b.hourlyRatePerGpu ? -1 : 1;
  const av = AVAILABILITY_RANK[a.availability] - AVAILABILITY_RANK[b.availability];
  if (av !== 0) return av;
  return a.id.localeCompare(b.id);
}

/**
 * What an offer would cost for `minutes` of compute, using the marketplace's own billing rule:
 * per-second offers are exact, per-hour offers round up to whole hours, and the minimum duration applies.
 */
export function estimateCost(offer: Offer, minutes: number): { billedMinutes: number; cost: bigint } {
  const wanted = Math.max(minutes, offer.minDurationMinutes);
  const billedMinutes = offer.billing === "per_hour" ? Math.ceil(wanted / 60) * 60 : Math.ceil(wanted);
  const cost = (offer.hourlyRate * BigInt(billedMinutes) + 59n) / 60n;
  return { billedMinutes, cost };
}

export interface DefaultConnectorOptions {
  tensorgrid?: TensorGridOptions;
  latens?: LatensOptions;
  idlex?: IdlexOptions;
}

export function createConnectors(options: DefaultConnectorOptions = {}): Connector[] {
  return [new TensorGridConnector(options.tensorgrid), new LatensConnector(options.latens), new IdlexConnector(options.idlex)];
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} did not answer within ${ms} ms`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}
