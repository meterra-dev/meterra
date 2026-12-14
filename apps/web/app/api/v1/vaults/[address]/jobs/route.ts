import { getAddress, isAddress } from "viem";
import { errorResponse, hostedService, json } from "@/lib/hosted";

export const dynamic = "force-dynamic";

/** A vault's jobs, newest first, with what each committed, paid, delivered and was charged. */
export async function GET(request: Request, { params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  if (!isAddress(address, { strict: false })) return json({ error: "Not an address", code: "invalid_input" }, { status: 400 });
  const limit = Number(new URL(request.url).searchParams.get("limit") ?? 25);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) return json({ error: "limit must be 1 to 50", code: "invalid_input" }, { status: 400 });
  try {
    const res = await hostedService().receipts({ vault: getAddress(address), limit });
    return json({ jobs: res.receipts.map((r) => r.onchain) });
  } catch (error) {
    return errorResponse(error);
  }
}
