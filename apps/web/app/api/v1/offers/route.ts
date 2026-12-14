import { isAddress, getAddress } from "viem";
import { isMarketplaceSlug, type MarketplaceSlug } from "@meterra/core";
import { parseUsdg } from "meterra/format";
import { errorResponse, hostedService, json } from "@/lib/hosted";

export const dynamic = "force-dynamic";

/** Live GPU offers from every marketplace, compared on one scale. Moves no money. */
export async function GET(request: Request) {
  try {
    const q = new URL(request.url).searchParams;
    const intParam = (name: string, min: number, max: number) => {
      const v = q.get(name);
      if (v === null || v === "") return undefined;
      const n = Number(v);
      if (!Number.isInteger(n) || n < min || n > max) throw Object.assign(new Error(`${name} must be a whole number from ${min} to ${max}`), { code: "invalid_input" });
      return n;
    };
    const markets = q.get("marketplaces")?.split(",").map((s) => s.trim()).filter(Boolean);
    if (markets?.some((m) => !isMarketplaceSlug(m))) return json({ error: "marketplaces must be tensorgrid, latens or idlex", code: "invalid_input" }, { status: 400 });
    const vault = q.get("vault");
    if (vault && !isAddress(vault, { strict: false })) return json({ error: "vault must be an address", code: "invalid_input" }, { status: 400 });
    const result = await hostedService().quote({
      gpu: q.get("gpu") || undefined,
      maxHourlyUsdg: parseUsdg(q.get("max_hourly_usdg") ?? undefined, "max_hourly_usdg"),
      minVramGb: intParam("min_vram_gb", 1, 2048),
      gpuCount: intParam("gpu_count", 1, 64),
      durationMinutes: intParam("duration_minutes", 1, 10_080),
      limit: intParam("limit", 1, 50),
      rentableOnly: q.get("rentable_only") === "true",
      marketplaces: markets as MarketplaceSlug[] | undefined,
      vault: vault ? getAddress(vault) : undefined,
    });
    return json(result, { cache: "public, s-maxage=30, stale-while-revalidate=60" });
  } catch (error) {
    if ((error as { code?: string }).code === "invalid_input" || /must be/.test((error as Error).message)) {
      return json({ error: (error as Error).message, code: "invalid_input" }, { status: 400 });
    }
    return errorResponse(error);
  }
}
