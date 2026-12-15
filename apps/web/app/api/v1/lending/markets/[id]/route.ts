import { readMorphoMarket, listedUsdgMarketIds } from "@meterra/core";
import { errorResponse, hostedService, json } from "@/lib/hosted";
import { CHAIN_ID, LENDING } from "@/lib/site";
import { marketView } from "@/lib/lending";

export const dynamic = "force-dynamic";

/** One Morpho market by id, including markets Morpho does not list. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!LENDING) return json({ error: "Backup funding is not available on this network.", code: "unsupported" }, { status: 422 });
  if (!/^0x[0-9a-fA-F]{64}$/.test(id)) return json({ error: "A market id is 0x followed by 64 letters and numbers.", code: "invalid_input" }, { status: 400 });
  try {
    const listed = await listedUsdgMarketIds(CHAIN_ID).then((ids) => ids.some((x) => x.toLowerCase() === id.toLowerCase())).catch(() => false);
    const market = await readMorphoMarket(hostedService().client as never, CHAIN_ID, id as `0x${string}`, listed);
    return json(marketView(market));
  } catch (error) {
    return errorResponse(error);
  }
}
