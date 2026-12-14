import { describe, expect, it } from "vitest";
import { marketplaceId, planSettlement, usdToUnits, type VaultJob } from "../src/index";

const DAY = 6 * 3600; // the default wait before settling
const CLOSED = 1_800_000_000;

function job(over: Partial<VaultJob> = {}): VaultJob {
  return {
    id: 1n,
    agent: "0x0000000000000000000000000000000000000001",
    destination: "0x0000000000000000000000000000000000000002",
    marketplace: "tensorgrid",
    marketplaceId: marketplaceId("tensorgrid"),
    gpu: "H100",
    gpuId: "0x00",
    gpuCount: 1,
    quoteRef: "0x00",
    evidence: "0x00",
    hourlyRate: usdToUnits(2.19),
    maxAmount: usdToUnits(6.6),
    paid: usdToUnits(3),
    refunded: 0n,
    deliveredValue: 0n,
    fee: 0n,
    openedAt: CLOSED - 5000,
    closedAt: CLOSED,
    deliveredSeconds: 4925,
    status: "Closed",
    ...over,
  };
}

describe("planSettlement", () => {
  it("waits six hours after close so refunds and disputes can land", () => {
    const plan = planSettlement(job(), CLOSED + DAY - 1, 100);
    expect(plan.action).toBe("skip");
    expect(planSettlement(job(), CLOSED + DAY, 100).action).toBe("settle");
  });

  it("prices per-second jobs by delivered time, capped at what was paid", () => {
    const plan = planSettlement(job(), CLOSED + DAY, 100);
    if (plan.action !== "settle") throw new Error(plan.reason);
    // 4925 seconds at 2.19 an hour is 2.9960416..., rounded up to the micro-unit.
    expect(plan.deliveredValue).toBe(2_996_042n);
    expect(plan.fee).toBe(29_960n);
  });

  it("never counts more seconds than the job was open", () => {
    const plan = planSettlement(job({ deliveredSeconds: 99_999 }), CLOSED + DAY, 100);
    if (plan.action !== "settle") throw new Error(plan.reason);
    expect(plan.deliveredValue).toBe(usdToUnits(3)); // 5000 s would cost 3.04, so the paid 3.00 caps it
  });

  it("subtracts recorded refunds", () => {
    const plan = planSettlement(job({ marketplace: "latens", marketplaceId: marketplaceId("latens"), refunded: usdToUnits(1) }), CLOSED + DAY, 100);
    if (plan.action !== "settle") throw new Error(plan.reason);
    expect(plan.deliveredValue).toBe(usdToUnits(2));
    expect(plan.fee).toBe(20_000n);
  });

  it("settles a fully refunded job at zero with no fee", () => {
    const plan = planSettlement(job({ marketplace: "idlex", gpu: "JOB", refunded: usdToUnits(3) }), CLOSED + DAY, 100);
    if (plan.action !== "settle") throw new Error(plan.reason);
    expect(plan.deliveredValue).toBe(0n);
    expect(plan.fee).toBe(0n);
  });

  it("treats per-job compute on a rental marketplace as per job", () => {
    const plan = planSettlement(job({ gpu: "JOB", deliveredSeconds: 0 }), CLOSED + DAY, 100);
    if (plan.action !== "settle") throw new Error(plan.reason);
    expect(plan.deliveredValue).toBe(usdToUnits(3));
  });

  it("leaves open, settled and owner-disputed jobs alone", () => {
    for (const status of ["Open", "Settled", "Disputed"] as const) {
      expect(planSettlement(job({ status }), CLOSED + 10 * DAY, 100).action).toBe("skip");
    }
  });

  it("does not guess for an unknown marketplace", () => {
    expect(planSettlement(job({ marketplace: null }), CLOSED + DAY, 100).action).toBe("skip");
  });
});
