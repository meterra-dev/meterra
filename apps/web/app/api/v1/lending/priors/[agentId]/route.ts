import { priorsStockOptions, readPriorsAgent } from "@meterra/core";
import { errorResponse, hostedService, json } from "@/lib/hosted";
import { CHAIN_ID, LENDING } from "@/lib/site";

export const dynamic = "force-dynamic";

/** An ERC-8004 identity's standing on Priors, and the stock tokens it could open a line with. */
export async function GET(_: Request, { params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  if (!LENDING) return json({ error: "Backup funding is not available on this network.", code: "unsupported" }, { status: 422 });
  if (!/^\d{1,78}$/.test(agentId)) return json({ error: "An agent id is a whole number.", code: "invalid_input" }, { status: 400 });
  try {
    const client = hostedService().client as never;
    const id = BigInt(agentId);
    const [agent, stocks] = await Promise.all([readPriorsAgent(client, CHAIN_ID, id), priorsStockOptions(client, CHAIN_ID, id)]);
    return json({ agent, stocks });
  } catch (error) {
    return errorResponse(error);
  }
}
