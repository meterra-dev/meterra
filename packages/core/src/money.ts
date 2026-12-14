/** USDG uses 6 decimals on Robinhood Chain. Every amount in Meterra is held as integer base units. */
export const USDG_DECIMALS = 6;
const SCALE = 10n ** BigInt(USDG_DECIMALS);

/**
 * Parses a decimal USDG amount ("12.5", "0.000001", 3) into base units. Rejects negative values, more
 * than six decimals and anything that is not a plain decimal number, so no amount is ever rounded
 * silently.
 */
export function toUnits(amount: string | number): bigint {
  const text = typeof amount === "number" ? numberToPlainString(amount) : amount.trim();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) throw new RangeError(`Not a valid USDG amount: "${text}"`);
  const whole = match[1] ?? "0";
  const fraction = match[2] ?? "";
  if (fraction.length > USDG_DECIMALS) {
    throw new RangeError(`USDG has ${USDG_DECIMALS} decimals; "${text}" has ${fraction.length}`);
  }
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(USDG_DECIMALS, "0") || "0");
}

/** Converts a USD price that may carry float noise (0.1 + 0.2) to base units, rounding half up. */
export function usdToUnits(usd: number): bigint {
  if (!Number.isFinite(usd) || usd < 0) throw new RangeError(`Not a valid USD amount: ${usd}`);
  return BigInt(Math.round(usd * 1e6));
}

/** Base units to an exact decimal string with trailing zeros removed: 1500000n -> "1.5". */
export function fromUnits(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const whole = abs / SCALE;
  const fraction = (abs % SCALE).toString().padStart(USDG_DECIMALS, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/** Base units to a number. Only for display and charts; never feed the result back into money math. */
export function unitsToNumber(units: bigint): number {
  return Number(units) / 1e6;
}

/**
 * Formats base units for people: grouping, a fixed number of decimals (rounded half up) and a
 * currency suffix. Small non-zero amounts show more decimals instead of rounding to zero.
 */
export function formatUsdg(units: bigint, options: { decimals?: number; suffix?: boolean } = {}): string {
  const decimals = options.decimals ?? 2;
  const suffix = options.suffix ?? true;
  const negative = units < 0n;
  const abs = negative ? -units : units;
  let shown = decimals;
  // Keep a non-zero amount visible: 0.004 USDG should not print as 0.00.
  while (shown < USDG_DECIMALS && abs > 0n && abs < 10n ** BigInt(USDG_DECIMALS - shown) / 2n) shown++;
  const step = 10n ** BigInt(USDG_DECIMALS - shown);
  const rounded = ((abs + step / 2n) / step) * step;
  const whole = (rounded / SCALE).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = (rounded % SCALE).toString().padStart(USDG_DECIMALS, "0").slice(0, shown);
  const text = `${negative ? "-" : ""}${whole}${shown > 0 ? `.${fraction}` : ""}`;
  return suffix ? `${text} USDG` : text;
}

/** Cost of `seconds` at `hourlyRate` base units per hour, rounded up to the next base unit. */
export function costForSeconds(hourlyRate: bigint, seconds: number): bigint {
  if (seconds <= 0) return 0n;
  const s = BigInt(Math.ceil(seconds));
  return (hourlyRate * s + 3599n) / 3600n;
}

function numberToPlainString(value: number): string {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`Not a valid USDG amount: ${value}`);
  // toFixed avoids exponent notation for small values; trailing zeros are trimmed after.
  return value.toFixed(USDG_DECIMALS).replace(/\.?0+$/, "");
}
