import { getAddress, isAddress } from "viem";
import { errorResponse, hostedService, json } from "@/lib/hosted";

export const dynamic = "force-dynamic";

/** A vault's balance, limits, approvals, destinations and agents, read from Robinhood Chain. */
export async function GET(request: Request, { params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  if (!isAddress(address, { strict: false })) return json({ error: "Not an address", code: "invalid_input" }, { status: 400 });
  const agent = new URL(request.url).searchParams.get("agent");
  if (agent && !isAddress(agent, { strict: false })) return json({ error: "agent must be an address", code: "invalid_input" }, { status: 400 });
  try {
    const code = await hostedService().client.getCode({ address: getAddress(address) });
    if (!code || code === "0x") return json({ error: "No contract at this address on this network.", code: "not_found" }, { status: 404 });
    return json(await hostedService().vault({ vault: getAddress(address), agent: agent ? getAddress(agent) : undefined }));
  } catch (error) {
    return errorResponse(error);
  }
}
