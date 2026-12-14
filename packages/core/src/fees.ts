/** Meterra's V1 fee: 1% of compute actually delivered. The vault contract caps it at 1% too. */
export const METERRA_FEE_BPS = 100;
export const MAX_FEE_BPS = 100;

/**
 * Fee on `deliveredValue` USDG base units, rounded down, exactly as MeterraVault.settleJob computes it.
 * No fee is ever charged on failed, refunded or undelivered compute: pass only what was delivered.
 */
export function feeFor(deliveredValue: bigint, bps: number = METERRA_FEE_BPS): bigint {
  if (!Number.isInteger(bps) || bps < 0 || bps > MAX_FEE_BPS) throw new RangeError(`Fee must be 0 to ${MAX_FEE_BPS} bps`);
  if (deliveredValue <= 0n) return 0n;
  return (deliveredValue * BigInt(bps)) / 10_000n;
}
