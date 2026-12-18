import { listUsdgMarkets } from "@meterra/core";
import { errorResponse, hostedService, json } from "@/lib/hosted";
import { marketView } from "@/lib/lending";
import { CHAIN_ID, LENDING } from "@/lib/site";

export const dynamic = "force-dynamic";

let cached: { at: number; body: unknown } | undefined;

/** The USDG markets Morpho lists on Robinhood Chain, with live terms, for backup funding. */
export async function GET() {
  if (!LENDING) return json({ error: "Backup funding is not available on this network.", code: "unsupported" }, { status: 422 });
  try {
    if (!cached || Date.now() - cached.at > 5 * 60_000) {
      const markets = await listUsdgMarkets(hostedService().client as never, CHAIN_ID);
      cached = { at: Date.now(), body: { markets: markets.map(marketView) } };
    }
    return json(cached.body, { cache: "public, s-maxage=300, stale-while-revalidate=600" });
  } catch (error) {
    return errorResponse(error);
  }
}
