import { reconcile } from "./reconcile";
import { PER_JOB_GPU } from "./gpu";
import type { MarketplaceSlug } from "./marketplaces";
import type { Billing } from "./types";
import type { VaultJob } from "./vault";

const RENTAL_BILLING: Record<MarketplaceSlug, Billing> = { tensorgrid: "per_second", latens: "per_hour", idlex: "per_job" };

/** How long a closed job waits before it is settled, so refunds can be recorded and owners can dispute. */
export const DEFAULT_SETTLE_AFTER_SECONDS = 24 * 60 * 60;

export type SettlementPlan =
  | { action: "settle"; jobId: bigint; deliveredValue: bigint; fee: bigint; reason: string }
  | { action: "skip"; jobId: bigint; reason: string };

/**
 * Decides what the settler should record for one job, from on-chain facts alone.
 *
 * Delivered value is never more than the job paid, net of refunds. For per-second billing it is also
 * capped at the time the agent reported and the time the job was open, priced at the job's hourly rate.
 * Hourly and per-job marketplaces bill by the hour or by the verified job, so the net paid amount stands.
 * Jobs the owner disputed are left for the owner; the settler never overrides them.
 */
export function planSettlement(job: VaultJob, nowSeconds: number, feeBps: number, settleAfterSeconds = DEFAULT_SETTLE_AFTER_SECONDS): SettlementPlan {
  const id = job.id;
  if (job.status === "Settled") return { action: "skip", jobId: id, reason: "already settled" };
  if (job.status === "Disputed") return { action: "skip", jobId: id, reason: "disputed by the owner" };
  if (job.status !== "Closed") return { action: "skip", jobId: id, reason: `job is ${job.status.toLowerCase()}` };
  const waitUntil = job.closedAt + settleAfterSeconds;
  if (nowSeconds < waitUntil) return { action: "skip", jobId: id, reason: `waiting until ${new Date(waitUntil * 1000).toISOString()}` };
  if (!job.marketplace) return { action: "skip", jobId: id, reason: "unknown marketplace, needs a person to look" };

  const billing: Billing = job.gpu === PER_JOB_GPU ? "per_job" : RENTAL_BILLING[job.marketplace];
  const wallSeconds = Math.max(0, job.closedAt - job.openedAt);
  const result = reconcile({
    billing,
    hourlyRate: job.hourlyRate,
    paid: job.paid,
    refunded: job.refunded,
    agentSeconds: Math.min(job.deliveredSeconds, wallSeconds),
    // Per-job marketplaces charge only after their own check; a recorded refund means it failed.
    jobVerified: billing === "per_job" ? true : undefined,
  });

  const deliveredValue = result.deliveredValue;
  const fee = (deliveredValue * BigInt(feeBps)) / 10_000n;
  return {
    action: "settle",
    jobId: id,
    deliveredValue,
    fee,
    reason: `${billing.replace("_", " ")}, paid ${job.paid}, refunded ${job.refunded}, ${Math.min(job.deliveredSeconds, wallSeconds)}s delivered`,
  };
}
