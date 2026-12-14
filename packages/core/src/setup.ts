import type { Hex } from "viem";
import { gpuCatalog, gpuId } from "./gpu";
import { MARKETPLACE_SLUGS, marketplaceId } from "./marketplaces";
import { usdToUnits } from "./money";
import type { VaultPolicy } from "./vault";

/** The limits a new vault starts with in the dashboard. The owner can change every one. */
export const RECOMMENDED_POLICY: VaultPolicy = {
  maxGpuHourlyRate: usdToUnits(4),
  maxPerJob: usdToUnits(50),
  dailyLimit: usdToUnits(100),
  maxJobsPerAgent: 3,
};

export interface VaultSetup {
  policy: VaultPolicy;
  marketplaces: Hex[];
  gpus: Hex[];
  /** Seconds added to UTC to find the owner's day, from -14 to +14 hours. */
  dayOffset: number;
}

/** Seconds to add to UTC for a time zone offset as JavaScript reports it (minutes behind UTC). */
export function dayOffsetFromTimezone(timezoneOffsetMinutes: number): number {
  const seconds = -Math.round(timezoneOffsetMinutes) * 60;
  return Math.max(-14 * 3600, Math.min(14 * 3600, seconds));
}

/**
 * A setup that makes a vault usable as soon as it is funded and an agent is added: recommended limits,
 * every marketplace and every GPU model approved, and the daily limit on the owner's local day.
 */
export function recommendedSetup(dayOffset = 0, policy: VaultPolicy = RECOMMENDED_POLICY): VaultSetup {
  return {
    policy,
    marketplaces: MARKETPLACE_SLUGS.map((m) => marketplaceId(m)),
    gpus: gpuCatalog().map((g) => gpuId(g.key)),
    dayOffset,
  };
}

/** The tuple form the contract's createVaultWithSetup expects. */
export function setupArgs(setup: VaultSetup) {
  return {
    policy: {
      maxGpuHourlyRate: setup.policy.maxGpuHourlyRate,
      maxPerJob: setup.policy.maxPerJob,
      dailyLimit: setup.policy.dailyLimit,
      maxJobsPerAgent: setup.policy.maxJobsPerAgent,
    },
    marketplaces: setup.marketplaces,
    gpus: setup.gpus,
    dayOffset: setup.dayOffset,
  } as const;
}
