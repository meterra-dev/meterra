import { errorResponse, hostedService, json } from "@/lib/hosted";
import { FACTORY, NETWORK } from "@/lib/site";

export const dynamic = "force-dynamic";

/** Connector health and chain reachability. */
export async function GET() {
  try {
    const s = hostedService();
    const [marketplaces, block] = await Promise.all([s.aggregator.health(), s.client.getBlockNumber().then(String).catch(() => null)]);
    return json(
      { ok: marketplaces.some((m) => m.ok), network: NETWORK, chain_id: s.chain.id, latest_block: block, factory: FACTORY, marketplaces, checked_at: new Date().toISOString() },
      { cache: "public, s-maxage=30" },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
