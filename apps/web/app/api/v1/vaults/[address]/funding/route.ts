import { getAddress, isAddress } from "viem";
import { readFundingDetails } from "@meterra/core";
import { errorResponse, hostedService, json } from "@/lib/hosted";
import { FUNDING_FACTORY } from "@/lib/site";

export const dynamic = "force-dynamic";

/** The vault's backup funding sources in detail: collateral, loans, limits and what each could lend now. */
export async function GET(_: Request, { params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  if (!isAddress(address, { strict: false })) return json({ error: "Not an address", code: "invalid_input" }, { status: 400 });
  try {
    return json({ sources: await readFundingDetails(hostedService().client as never, getAddress(address), FUNDING_FACTORY) });
  } catch (error) {
    return errorResponse(error);
  }
}
