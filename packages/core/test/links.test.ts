import { describe, expect, it } from "vitest";
import { approvalLink, dashboardLink, parseApprovals, payerAddressFor, payerKeyFor } from "../src/links";

const VAULT = "0x1111111111111111111111111111111111111111";
const A = "0x2222222222222222222222222222222222222222";
const B = "0x3333333333333333333333333333333333333333";

describe("dashboard links", () => {
  it("round-trips approval requests", () => {
    const url = new URL(approvalLink(VAULT, [{ address: A, marketplace: "latens" }, { address: B, marketplace: "idlex", payer: true }], "https://x.test/app"));
    expect(url.searchParams.get("vault")).toBe(VAULT);
    expect(parseApprovals(url.searchParams.get("approve"))).toEqual([
      { address: A, marketplace: "latens" },
      { address: B, marketplace: "idlex", payer: true },
    ]);
  });

  it("drops malformed and duplicate entries", () => {
    expect(parseApprovals(`${A}:latens,${A}:latens,0x12:latens,${B}:nowhere,${B}:idlex:other,${B}:idlex`)).toEqual([
      { address: A, marketplace: "latens" },
      { address: B, marketplace: "idlex" },
    ]);
    expect(parseApprovals(null)).toEqual([]);
  });

  it("links to a section", () => {
    expect(dashboardLink(VAULT, { section: "controls", base: "https://x.test/app" })).toBe(`https://x.test/app?vault=${VAULT}&section=controls`);
  });

  it("derives a stable payment wallet that differs from the agent", () => {
    const key = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
    expect(payerKeyFor(key)).toBe(payerKeyFor(key));
    expect(payerKeyFor(key)).not.toBe(key);
    expect(payerAddressFor(key)).toMatch(/^0x[0-9a-fA-F]{40}$/);
  });
});
