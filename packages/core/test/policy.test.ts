import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { checkPurchase, spendableNow, reconcile, buildReceipt, receiptHash, verifyReceipt, canonicalJson, type VaultPolicyState } from "../src/index";

const tgDest = "0x00000000000000000000000000000000000000aa" as Address;
const agent = "0x00000000000000000000000000000000000000bb" as Address;
const vault = "0x00000000000000000000000000000000000000cc" as Address;

function state(over: Partial<VaultPolicyState> = {}): VaultPolicyState {
  return {
    frozen: false,
    maxGpuHourlyRate: 4_000_000n,
    maxPerJob: 50_000_000n,
    dailyLimit: 120_000_000n,
    remainingToday: 120_000_000n,
    maxJobsPerAgent: 3,
    openJobCount: 0,
    available: 1_000_000_000n,
    approvedMarketplaces: ["tensorgrid", "latens"],
    approvedGpus: ["H100", "A100"],
    activeDestinations: [{ address: tgDest, marketplace: "tensorgrid" }],
    agent: { address: agent, active: true, allowance: 200_000_000n, openJobs: 0 },
    ...over,
  };
}

const ok = { marketplace: "tensorgrid" as const, gpu: "NVIDIA H100 80GB", gpuCount: 1, hourlyRate: 2_000_000n, amount: 10_000_000n, destination: tgDest };

describe("policy engine", () => {
  it("allows a purchase inside every limit", () => {
    expect(checkPurchase(state(), ok)).toEqual({ allowed: true, violations: [] });
  });

  const cases: [string, Partial<VaultPolicyState>, Partial<typeof ok>, string][] = [
    ["frozen", { frozen: true }, {}, "IsFrozen"],
    ["inactive agent", { agent: { address: agent, active: false, allowance: 1n, openJobs: 0 } }, {}, "NotAgent"],
    ["no agent", { agent: null }, {}, "NotAgent"],
    ["marketplace", {}, { marketplace: "idlex" as never }, "MarketplaceNotApproved"],
    ["gpu", {}, { gpu: "RTX 4090" }, "GpuNotApproved"],
    ["destination", {}, { destination: "0x00000000000000000000000000000000000000dd" as Address }, "DestinationNotActive"],
    ["no destination", { activeDestinations: [] }, { destination: undefined as never }, "DestinationNotActive"],
    ["hourly rate", {}, { hourlyRate: 4_000_001n }, "HourlyRateTooHigh"],
    ["per job", {}, { amount: 50_000_001n }, "PerJobLimitExceeded"],
    ["jobs per agent", { agent: { address: agent, active: true, allowance: 200_000_000n, openJobs: 3 } }, {}, "TooManyOpenJobs"],
    ["price per GPU", {}, { gpuCount: 2, hourlyRate: 8_000_001n }, "HourlyRateTooHigh"],
    ["daily", { remainingToday: 9_999_999n }, {}, "DailyLimitExceeded"],
    ["allowance", { agent: { address: agent, active: true, allowance: 1n, openJobs: 0 } }, {}, "AllowanceExceeded"],
    ["available", { available: 5n }, {}, "InsufficientAvailable"],
    ["zero", {}, { amount: 0n }, "ZeroAmount"],
  ];
  it.each(cases)("blocks on %s", (_name, s, p, code) => {
    const r = checkPurchase(state(s), { ...ok, ...p });
    expect(r.allowed).toBe(false);
    expect(r.violations.map((v) => v.code)).toContain(code);
    for (const v of r.violations) expect(v.message.length).toBeGreaterThan(5);
  });

  it("judges price per GPU, so multi-GPU machines fit a per-GPU limit", () => {
    // 8 GPUs at 2.19 each is 17.52 an hour, under 8 x 4.00.
    expect(checkPurchase(state(), { ...ok, gpuCount: 8, hourlyRate: 17_520_000n, amount: 40_000_000n }).allowed).toBe(true);
  });

  it("counts open jobs per agent, not across the vault", () => {
    expect(checkPurchase(state({ openJobCount: 9 }), ok).allowed).toBe(true);
  });

  it("reports every violation at once", () => {
    const r = checkPurchase(state({ frozen: true, available: 0n }), { ...ok, hourlyRate: 9_000_000n });
    expect(r.violations.map((v) => v.code)).toEqual(expect.arrayContaining(["IsFrozen", "HourlyRateTooHigh", "InsufficientAvailable"]));
  });

  it("computes what can be spent right now", () => {
    expect(spendableNow(state())).toBe(50_000_000n);
    expect(spendableNow(state({ remainingToday: 7n }))).toBe(7n);
    expect(spendableNow(state({ frozen: true }))).toBe(0n);
    expect(spendableNow(state({ agent: { address: agent, active: true, allowance: 200_000_000n, openJobs: 3 } }))).toBe(0n);
  });

  it("counts backup funding toward what the vault can pay", () => {
    const short = { available: 4_000_000n, backupRoom: 8_000_000n };
    expect(checkPurchase(state(short), ok).allowed).toBe(true);
    const r = checkPurchase(state(short), { ...ok, amount: 13_000_000n });
    expect(r.violations.map((v) => v.code)).toEqual(["InsufficientAvailable"]);
    expect(r.violations[0]!.message).toMatch(/plus 8.00 USDG of backup funding/);
    expect(spendableNow(state(short))).toBe(12_000_000n);
    // Limits still apply on top of backup funding.
    expect(spendableNow(state({ ...short, backupRoom: 900_000_000n }))).toBe(50_000_000n);
  });
});

describe("reconciliation", () => {
  const base = { billing: "per_second" as const, hourlyRate: 3_600_000n, paid: 3_600_000n };

  it("is consistent when sources agree", () => {
    const r = reconcile({ ...base, billedSeconds: 3600, marketplaceRuntimeSeconds: 3600, watcherSeconds: 3590, agentSeconds: 3580 });
    expect(r.status).toBe("consistent");
    expect(r.deliveredSeconds).toBe(3580);
    expect(r.deliveredValue).toBe(3_580_000n);
    expect(r.sources).toEqual(["marketplace", "watcher", "agent"]);
  });

  it("flags billing for time nobody saw", () => {
    const r = reconcile({ ...base, billedSeconds: 3600, marketplaceRuntimeSeconds: 3600, watcherSeconds: 1200 });
    expect(r.status).toBe("mismatch");
    expect(r.discrepancies.map((d) => d.code)).toContain("BILLED_MORE_THAN_OBSERVED");
    expect(r.deliveredValue).toBe(1_200_000n);
  });

  it("flags the wrong GPU and slow hardware", () => {
    const r = reconcile({ ...base, marketplaceRuntimeSeconds: 3600, watcherSeconds: 3600, gpuExpected: "H100", gpuReported: "NVIDIA A100-SXM4-80GB", expectedThroughput: 100, measuredThroughput: 40 });
    const codes = r.discrepancies.map((d) => d.code);
    expect(codes).toContain("GPU_MISMATCH");
    expect(codes).toContain("LOW_PERFORMANCE");
    expect(r.status).toBe("mismatch");
  });

  it("accepts a matching GPU written differently", () => {
    const r = reconcile({ ...base, marketplaceRuntimeSeconds: 100, watcherSeconds: 100, gpuExpected: "H100", gpuReported: "NVIDIA H100 80GB HBM3" });
    expect(r.discrepancies).toHaveLength(0);
  });

  it("needs an independent source to call it consistent", () => {
    expect(reconcile({ ...base, marketplaceRuntimeSeconds: 3600 }).status).toBe("insufficient_evidence");
    expect(reconcile({ ...base }).status).toBe("insufficient_evidence");
  });

  it("never values delivery above what was paid net of refunds", () => {
    const r = reconcile({ ...base, paid: 1_000_000n, refunded: 400_000n, watcherSeconds: 3600, agentSeconds: 3600 });
    expect(r.deliveredValue).toBe(600_000n);
  });

  it("treats whole-hour billing as a disclosed term", () => {
    const r = reconcile({ billing: "per_hour", hourlyRate: 1_000_000n, paid: 2_000_000n, watcherSeconds: 3700, agentSeconds: 3700 });
    expect(r.status).toBe("consistent");
    expect(r.deliveredValue).toBe(2_000_000n);
  });

  it("handles per-job marketplaces by their verification", () => {
    expect(reconcile({ billing: "per_job", hourlyRate: 0n, paid: 4000n, jobVerified: true }).deliveredValue).toBe(4000n);
    const failed = reconcile({ billing: "per_job", hourlyRate: 0n, paid: 4000n, jobVerified: false });
    expect(failed.status).toBe("mismatch");
    expect(failed.deliveredValue).toBe(0n);
    expect(reconcile({ billing: "per_job", hourlyRate: 0n, paid: 4000n }).status).toBe("insufficient_evidence");
  });

  it("warns when more was paid than billed", () => {
    const r = reconcile({ ...base, paid: 3_600_000n, billedSeconds: 1200, marketplaceRuntimeSeconds: 1200, watcherSeconds: 1200 });
    expect(r.discrepancies.map((d) => d.code)).toContain("PAID_MORE_THAN_BILLED");
    expect(r.status).toBe("consistent");
  });
});

describe("receipts", () => {
  const input = {
    vault,
    jobId: 7n,
    agent,
    marketplace: "tensorgrid" as const,
    gpu: "H100",
    hourlyRate: 2_000_000n,
    committed: 10_000_000n,
    paid: 4_000_000n,
    state: "SETTLED" as const,
    openedAt: "2026-12-14T10:00:00.000Z",
    closedAt: "2026-12-14T12:00:00.000Z",
    reconciliation: reconcile({ billing: "per_second", hourlyRate: 2_000_000n, paid: 4_000_000n, watcherSeconds: 7200, agentSeconds: 7200 }),
  };

  it("hashes the same receipt the same way, whenever it is issued", () => {
    const a = buildReceipt({ ...input, issuedAt: "2026-12-14T12:00:01.000Z" });
    const b = buildReceipt({ ...input, issuedAt: "2027-01-01T00:00:00.000Z" });
    expect(receiptHash(a)).toBe(receiptHash(b));
    expect(verifyReceipt(a, receiptHash(b))).toBe(true);
  });

  it("changes the hash when any money field changes", () => {
    const a = buildReceipt(input);
    const b = buildReceipt({ ...input, paid: 4_000_001n });
    expect(receiptHash(a)).not.toBe(receiptHash(b));
    expect(verifyReceipt(b, receiptHash(a))).toBe(false);
  });

  it("serializes with sorted keys and bigints as strings", () => {
    expect(canonicalJson({ b: 1n, a: { d: 2, c: [3n] } })).toBe('{"a":{"c":["3"],"d":2},"b":"1"}');
    const r = buildReceipt(input);
    expect(r.deliveredValue).toBe("4000000");
    expect(r.marketplaceId).toMatch(/^0x[0-9a-f]{64}$/);
  });
});
