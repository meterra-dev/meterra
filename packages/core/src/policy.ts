import type { Address } from "viem";
import { findGpu, normalizeGpu } from "./gpu.js";
import type { MarketplaceSlug } from "./marketplaces.js";
import { formatUsdg } from "./money.js";

/**
 * Everything the vault would check when an agent opens a job, read from the chain. The policy engine
 * runs the same checks before any transaction is sent, so an agent learns why a purchase is not
 * allowed without paying gas for a revert. The contract stays the enforcer.
 */
export interface VaultPolicyState {
  frozen: boolean;
  maxHourlyRate: bigint;
  maxPerJob: bigint;
  dailyLimit: bigint;
  remainingToday: bigint;
  maxConcurrentJobs: number;
  openJobCount: number;
  available: bigint;
  approvedMarketplaces: MarketplaceSlug[];
  /** GPU keys, e.g. ["H100", "A100"]. */
  approvedGpus: string[];
  /** Destinations whose waiting period has passed. */
  activeDestinations: { address: Address; marketplace: MarketplaceSlug }[];
  agent: { address: Address; active: boolean; allowance: bigint } | null;
}

export interface PurchaseCheck {
  marketplace: MarketplaceSlug;
  gpu: string;
  hourlyRate: bigint;
  amount: bigint;
  destination?: Address | null;
}

export type ViolationCode =
  | "IsFrozen"
  | "NotAgent"
  | "MarketplaceNotApproved"
  | "GpuNotApproved"
  | "DestinationNotActive"
  | "HourlyRateTooHigh"
  | "PerJobLimitExceeded"
  | "DailyLimitExceeded"
  | "TooManyOpenJobs"
  | "AllowanceExceeded"
  | "InsufficientAvailable"
  | "ZeroAmount";

export interface Violation {
  code: ViolationCode;
  message: string;
}

export interface PolicyResult {
  allowed: boolean;
  violations: Violation[];
}

/** Runs the same checks, in the same order, as MeterraVault.openJob. */
export function checkPurchase(state: VaultPolicyState, p: PurchaseCheck): PolicyResult {
  const v: Violation[] = [];
  const f = (u: bigint) => formatUsdg(u);
  if (state.frozen) v.push({ code: "IsFrozen", message: "The owner has frozen spending." });
  if (!state.agent || !state.agent.active) v.push({ code: "NotAgent", message: "This agent is not active on the vault." });
  if (p.amount <= 0n) v.push({ code: "ZeroAmount", message: "The amount must be above zero." });
  if (!state.approvedMarketplaces.includes(p.marketplace)) {
    v.push({ code: "MarketplaceNotApproved", message: `${p.marketplace} is not an approved marketplace.` });
  }
  const gpuKey = (findGpu(p.gpu)?.key ?? normalizeGpu(p.gpu).key).toUpperCase();
  if (!state.approvedGpus.some((g) => g.toUpperCase() === gpuKey)) {
    v.push({ code: "GpuNotApproved", message: `${p.gpu} is not an approved GPU model.` });
  }
  const destinations = state.activeDestinations.filter((d) => d.marketplace === p.marketplace);
  if (p.destination) {
    if (!destinations.some((d) => d.address.toLowerCase() === p.destination!.toLowerCase())) {
      v.push({ code: "DestinationNotActive", message: `${p.destination} is not an active ${p.marketplace} destination.` });
    }
  } else if (destinations.length === 0) {
    v.push({ code: "DestinationNotActive", message: `No active payment destination for ${p.marketplace}.` });
  }
  if (p.hourlyRate > state.maxHourlyRate) {
    v.push({ code: "HourlyRateTooHigh", message: `${f(p.hourlyRate)} per hour is above the ${f(state.maxHourlyRate)} limit.` });
  }
  if (p.amount > state.maxPerJob) {
    v.push({ code: "PerJobLimitExceeded", message: `${f(p.amount)} is above the ${f(state.maxPerJob)} per-job limit.` });
  }
  if (state.openJobCount >= state.maxConcurrentJobs) {
    v.push({ code: "TooManyOpenJobs", message: `${state.openJobCount} of ${state.maxConcurrentJobs} jobs are already open.` });
  }
  if (p.amount > state.remainingToday) {
    v.push({ code: "DailyLimitExceeded", message: `${f(p.amount)} is more than the ${f(state.remainingToday)} left today.` });
  }
  if (state.agent && p.amount > state.agent.allowance) {
    v.push({ code: "AllowanceExceeded", message: `${f(p.amount)} is more than this agent's ${f(state.agent.allowance)} allowance.` });
  }
  if (p.amount > state.available) {
    v.push({ code: "InsufficientAvailable", message: `${f(p.amount)} is more than the ${f(state.available)} available in the vault.` });
  }
  return { allowed: v.length === 0, violations: v };
}

/** The largest amount the agent could commit right now, under every limit at once. */
export function spendableNow(state: VaultPolicyState): bigint {
  if (state.frozen || !state.agent?.active || state.openJobCount >= state.maxConcurrentJobs) return 0n;
  return [state.maxPerJob, state.remainingToday, state.agent.allowance, state.available].reduce((a, b) => (a < b ? a : b));
}
