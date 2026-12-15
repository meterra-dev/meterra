import type { MorphoMarket } from "@meterra/core";

/** A Morpho market as the lending API returns it. Amounts are base-unit strings. */
export function marketView(m: MorphoMarket) {
  return {
    id: m.id,
    listed: m.listed,
    params: { loanToken: m.params.loanToken, collateralToken: m.params.collateralToken, oracle: m.params.oracle, irm: m.params.irm, lltv: m.params.lltv.toString() },
    collateral: m.collateral,
    lltv_bps: m.lltvBps,
    liquidity: m.liquidity.toString(),
    borrow_apy: m.borrowApy,
    price: m.price === null ? null : m.price.toString(),
  };
}
