import { fromUnits } from "@meterra/core";

/** USDG base units as a plain decimal string, the form agents read most reliably: 2200000n -> "2.2". */
export const usdg = (units: bigint | string | null | undefined): string | null =>
  units === null || units === undefined ? null : fromUnits(typeof units === "string" ? BigInt(units) : units);

/** JSON that survives bigints, for tool results and API answers. */
export function toJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2);
}

/** Parses a USDG decimal string from a tool argument into base units, with a readable error. */
export function parseUsdg(value: string | number | undefined, field: string): bigint | undefined {
  if (value === undefined || value === "") return undefined;
  const text = String(value).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(text)) throw new Error(`${field} must be a USDG amount like 12.5 (at most 6 decimals).`);
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
}
