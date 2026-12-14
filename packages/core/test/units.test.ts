import { describe, expect, it } from "vitest";
import { keccak256, toBytes } from "viem";
import {
  costForSeconds,
  feeFor,
  findGpu,
  formatUsdg,
  fromUnits,
  gpuFromId,
  gpuId,
  gpuMatches,
  marketplaceFromId,
  marketplaceId,
  normalizeGpu,
  toUnits,
  usdToUnits,
  canTransition,
  isTerminal,
  Transaction,
  InvalidTransitionError,
  TX_STATES,
  nextStates,
} from "../src/index.js";

describe("money", () => {
  it("parses decimal amounts exactly", () => {
    expect(toUnits("1")).toBe(1_000_000n);
    expect(toUnits("12.5")).toBe(12_500_000n);
    expect(toUnits("0.000001")).toBe(1n);
    expect(toUnits("0")).toBe(0n);
    expect(toUnits(3)).toBe(3_000_000n);
    expect(toUnits(0.1)).toBe(100_000n);
    expect(toUnits(" 7.25 ")).toBe(7_250_000n);
  });

  it("rejects amounts it would have to round", () => {
    expect(() => toUnits("0.0000001")).toThrow(/6 decimals/);
    expect(() => toUnits("-1")).toThrow();
    expect(() => toUnits("1e3")).toThrow();
    expect(() => toUnits("abc")).toThrow();
    expect(() => toUnits("")).toThrow();
    expect(() => toUnits(Number.NaN)).toThrow();
  });

  it("round-trips through fromUnits", () => {
    for (const s of ["0", "1", "1.5", "0.000001", "123456.789012", "1000000"]) {
      expect(fromUnits(toUnits(s))).toBe(s);
    }
    expect(fromUnits(-1_500_000n)).toBe("-1.5");
  });

  it("converts float USD without drift", () => {
    expect(usdToUnits(0.1 + 0.2)).toBe(300_000n);
    expect(usdToUnits(2.49)).toBe(2_490_000n);
    expect(() => usdToUnits(-1)).toThrow();
  });

  it("formats for people and keeps tiny amounts visible", () => {
    expect(formatUsdg(1_234_567_890n)).toBe("1,234.57 USDG");
    expect(formatUsdg(4_000n)).toBe("0.004 USDG");
    expect(formatUsdg(1n)).toBe("0.000001 USDG");
    expect(formatUsdg(0n)).toBe("0.00 USDG");
    expect(formatUsdg(5_000_000n, { suffix: false })).toBe("5.00");
    expect(formatUsdg(999_995n)).toBe("1.00 USDG");
    expect(formatUsdg(-2_500_000n)).toBe("-2.50 USDG");
  });

  it("prices seconds at an hourly rate, rounding up", () => {
    expect(costForSeconds(3_600_000n, 1)).toBe(1_000n);
    expect(costForSeconds(3_600_000n, 3600)).toBe(3_600_000n);
    expect(costForSeconds(1_000_000n, 1)).toBe(278n);
    expect(costForSeconds(1_000_000n, 0)).toBe(0n);
  });

  it("charges 1% of delivered value, like the contract", () => {
    expect(feeFor(30_000_000n)).toBe(300_000n);
    expect(feeFor(99n)).toBe(0n);
    expect(feeFor(0n)).toBe(0n);
    expect(feeFor(10_000n, 50)).toBe(50n);
    expect(() => feeFor(1n, 101)).toThrow();
  });
});

describe("gpu catalog", () => {
  const cases: [string, string, boolean?][] = [
    ["NVIDIA H100 80GB HBM3", "H100"],
    ["H100 SXM5", "H100"],
    ["h100-nvl", "H100"],
    ["NVIDIA A100-SXM4-80GB", "A100"],
    ["A100 40GB PCIe", "A100"],
    ["A10G", "A10"],
    ["NVIDIA A10", "A10"],
    ["L40S", "L40S"],
    ["NVIDIA L40", "L40"],
    ["L4", "L4"],
    ["NVIDIA GeForce RTX 4090", "RTX 4090"],
    ["RTX_4090", "RTX 4090"],
    ["NVIDIA RTX 6000 Ada Generation", "RTX 6000 Ada"],
    ["RTX A6000", "RTX A6000"],
    ["NVIDIA GeForce RTX 4060 Laptop GPU", "RTX 4060", true],
    ["NVIDIA GeForce RTX 3070", "RTX 3070"],
    ["RTX 2080 Ti", "RTX 2080 Ti"],
    ["H200 141GB", "H200"],
    ["GH200", "GH200"],
    ["Tesla T4", "T4"],
    ["Tesla V100-SXM2-32GB", "V100"],
    ["AMD Instinct MI300X", "MI300X"],
  ];
  it.each(cases)("normalizes %s", (raw, key, laptop) => {
    const g = normalizeGpu(raw);
    expect(g.key).toBe(key);
    expect(g.known).toBe(true);
    expect(g.laptop).toBe(laptop ?? false);
  });

  it("keeps unknown labels as themselves", () => {
    const g = normalizeGpu("Quantum Brick 9000");
    expect(g.known).toBe(false);
    expect(g.key).toBe("Quantum Brick 9000");
  });

  it("flags the five index categories", () => {
    expect(["H100", "A100", "H200", "L40S", "RTX 4090"].every((k) => findGpu(k)?.indexed)).toBe(true);
    expect(findGpu("L40")?.indexed).toBe(false);
  });

  it("uses the same on-chain ids as the contracts", () => {
    expect(gpuId("H100")).toBe(keccak256(toBytes("NVIDIA H100")));
    expect(gpuId("nvidia h100")).toBe(gpuId("H100"));
    expect(gpuFromId(gpuId("RTX 4090"))?.key).toBe("RTX 4090");
    expect(marketplaceId("tensorgrid")).toBe(keccak256(toBytes("tensorgrid")));
    expect(marketplaceFromId(marketplaceId("latens"))).toBe("latens");
    expect(marketplaceFromId(keccak256(toBytes("nope")))).toBeUndefined();
  });

  it("matches labels to wanted models", () => {
    expect(gpuMatches("NVIDIA H100 PCIe", "H100")).toBe(true);
    expect(gpuMatches("NVIDIA H200", "H100")).toBe(false);
    expect(gpuMatches("RTX 4090", "nvidia rtx 4090")).toBe(true);
  });
});

describe("transaction states", () => {
  it("follows the brief's lifecycle", () => {
    const tx = new Transaction();
    for (const s of ["QUOTED", "POLICY_APPROVED", "FUNDED", "PAYMENT_INITIATED", "ACTIVE", "COMPLETED", "RECONCILING", "SETTLED"] as const) {
      tx.to(s);
    }
    expect(tx.state).toBe("SETTLED");
    expect(tx.history).toHaveLength(9);
    expect(isTerminal(tx.state)).toBe(true);
  });

  it("never settles straight from a payment", () => {
    expect(canTransition("PAYMENT_INITIATED", "SETTLED")).toBe(false);
    expect(canTransition("ACTIVE", "SETTLED")).toBe(false);
    expect(canTransition("COMPLETED", "SETTLED")).toBe(false);
    expect(canTransition("RECONCILING", "SETTLED")).toBe(true);
  });

  it("rejects invalid moves and leaves terminal states alone", () => {
    const tx = new Transaction();
    expect(() => tx.to("ACTIVE")).toThrow(InvalidTransitionError);
    for (const s of ["SETTLED", "REFUNDED", "CANCELLED"] as const) expect(nextStates(s)).toHaveLength(0);
  });

  it("gives every state a way forward or makes it terminal", () => {
    for (const s of TX_STATES) {
      expect(isTerminal(s) || nextStates(s).length > 0).toBe(true);
    }
  });
});
