import { costForSeconds } from "./money.js";
import type { Billing } from "./types.js";

/**
 * Evidence about one job, from each source the brief lists (section 9.1). Every field is optional:
 * reconciliation works with what is available and says when that is not enough.
 */
export interface Evidence {
  billing: Billing;
  hourlyRate: bigint;
  paid: bigint;
  /** Marketplace: seconds billed, and seconds it says the machine ran. */
  billedSeconds?: number | null;
  marketplaceRuntimeSeconds?: number | null;
  /** Watcher: seconds the machine was observed reachable with the GPU present. */
  watcherSeconds?: number | null;
  /** Agent: seconds its workload ran. */
  agentSeconds?: number | null;
  /** GPU the offer named, and GPU the machine reported (nvidia-smi or the marketplace). */
  gpuExpected?: string | null;
  gpuReported?: string | null;
  /** Lightweight performance test: expected and measured throughput in the same unit. */
  expectedThroughput?: number | null;
  measuredThroughput?: number | null;
  /** Per-job marketplaces: did the job complete and pass the marketplace's own check. */
  jobVerified?: boolean | null;
  refunded?: bigint;
}

export type DiscrepancyCode =
  | "BILLED_MORE_THAN_OBSERVED"
  | "GPU_MISMATCH"
  | "LOW_PERFORMANCE"
  | "SOURCES_DISAGREE"
  | "JOB_NOT_VERIFIED"
  | "PAID_MORE_THAN_BILLED";

export interface Discrepancy {
  code: DiscrepancyCode;
  severity: "warning" | "significant";
  detail: string;
}

export interface Reconciliation {
  status: "consistent" | "mismatch" | "insufficient_evidence";
  /** The best supported figure for compute actually delivered. */
  deliveredSeconds: number | null;
  /** USDG value of delivered compute: never more than what was paid net of refunds. */
  deliveredValue: bigint;
  discrepancies: Discrepancy[];
  /** Sources that reported a duration. */
  sources: string[];
}

export interface ReconcileOptions {
  /** Seconds of slack before billed and observed time count as different. */
  toleranceSeconds?: number;
  /** Fraction of slack, used when larger than `toleranceSeconds`. */
  toleranceRatio?: number;
  /** Measured throughput below this share of expected is flagged. */
  performanceFloor?: number;
}

/**
 * Compares what was billed with what independent sources saw delivered (brief section 9.2). It does
 * not prove a provider honest; it shows whether the records agree and, when they do not, by how much.
 */
export function reconcile(e: Evidence, options: ReconcileOptions = {}): Reconciliation {
  const tolSeconds = options.toleranceSeconds ?? 60;
  const tolRatio = options.toleranceRatio ?? 0.05;
  const floor = options.performanceFloor ?? 0.7;
  const discrepancies: Discrepancy[] = [];
  const netPaid = e.paid - (e.refunded ?? 0n) > 0n ? e.paid - (e.refunded ?? 0n) : 0n;

  if (e.billing === "per_job") {
    if (e.jobVerified === true) {
      return { status: "consistent", deliveredSeconds: e.marketplaceRuntimeSeconds ?? null, deliveredValue: netPaid, discrepancies, sources: ["marketplace"] };
    }
    if (e.jobVerified === false) {
      discrepancies.push({ code: "JOB_NOT_VERIFIED", severity: "significant", detail: "The marketplace did not verify the job result." });
      return { status: "mismatch", deliveredSeconds: null, deliveredValue: 0n, discrepancies, sources: ["marketplace"] };
    }
    return { status: "insufficient_evidence", deliveredSeconds: null, deliveredValue: 0n, discrepancies, sources: [] };
  }

  const observed: { source: string; seconds: number }[] = [];
  const push = (source: string, v: number | null | undefined) => {
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) observed.push({ source, seconds: v });
  };
  push("marketplace", e.marketplaceRuntimeSeconds);
  push("watcher", e.watcherSeconds);
  push("agent", e.agentSeconds);

  const independent = observed.filter((o) => o.source !== "marketplace");
  if (observed.length === 0) {
    return { status: "insufficient_evidence", deliveredSeconds: null, deliveredValue: 0n, discrepancies, sources: [] };
  }

  // Delivered time is the lowest figure any credible source reports: a buyer should not pay for time
  // that one of its own observers did not see.
  const delivered = Math.min(...observed.map((o) => o.seconds));
  const highest = Math.max(...observed.map((o) => o.seconds));
  const slack = (s: number) => Math.max(tolSeconds, s * tolRatio);

  if (highest - delivered > slack(highest)) {
    discrepancies.push({
      code: "SOURCES_DISAGREE",
      severity: "warning",
      detail: `Sources report between ${Math.round(delivered)} and ${Math.round(highest)} seconds.`,
    });
  }

  if (e.billedSeconds != null && e.billedSeconds - delivered > slack(e.billedSeconds) && e.billing === "per_second") {
    discrepancies.push({
      code: "BILLED_MORE_THAN_OBSERVED",
      severity: "significant",
      detail: `Billed ${Math.round(e.billedSeconds)} seconds; ${Math.round(delivered)} seconds were observed.`,
    });
  }

  if (e.gpuExpected && e.gpuReported) {
    const norm = (s: string) => s.toUpperCase().replace(/NVIDIA|GEFORCE|\s|-/g, "");
    if (!norm(e.gpuReported).includes(norm(e.gpuExpected).replace(/\d+GB$/, ""))) {
      discrepancies.push({ code: "GPU_MISMATCH", severity: "significant", detail: `Expected ${e.gpuExpected}; the machine reported ${e.gpuReported}.` });
    }
  }

  if (e.expectedThroughput && e.measuredThroughput != null && e.measuredThroughput < e.expectedThroughput * floor) {
    const pct = Math.round((e.measuredThroughput / e.expectedThroughput) * 100);
    discrepancies.push({ code: "LOW_PERFORMANCE", severity: "warning", detail: `Measured ${pct}% of the expected throughput.` });
  }

  // Hourly marketplaces bill whole hours by design; that rounding is a disclosed term, not a discrepancy,
  // so delivered value is capped at what was paid.
  const valueOfDelivered = e.billing === "per_hour" ? netPaid : costForSeconds(e.hourlyRate, delivered);
  const deliveredValue = valueOfDelivered < netPaid ? valueOfDelivered : netPaid;

  if (e.billing === "per_second" && e.billedSeconds != null) {
    const billedCost = costForSeconds(e.hourlyRate, e.billedSeconds);
    const slackValue = costForSeconds(e.hourlyRate, slack(e.billedSeconds));
    if (netPaid > billedCost + slackValue) {
      discrepancies.push({
        code: "PAID_MORE_THAN_BILLED",
        severity: "warning",
        detail: "More was paid than the billed time costs; the difference should come back as a refund.",
      });
    }
  }

  const significant = discrepancies.some((d) => d.severity === "significant");
  const status = significant ? "mismatch" : independent.length === 0 ? "insufficient_evidence" : "consistent";
  return {
    status,
    deliveredSeconds: Math.round(delivered),
    deliveredValue,
    discrepancies,
    sources: observed.map((o) => o.source),
  };
}
