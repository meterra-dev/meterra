import { keccak256, toBytes, type Hex } from "viem";

export type MarketplaceSlug = "tensorgrid" | "latens" | "idlex";

export interface MarketplaceInfo {
  slug: MarketplaceSlug;
  name: string;
  website: string;
  docs: string;
  apiBase: string;
  summary: string;
}

export const MARKETPLACES: Record<MarketplaceSlug, MarketplaceInfo> = {
  tensorgrid: {
    slug: "tensorgrid",
    name: "TensorGrid",
    website: "https://tensorgrid.run",
    docs: "https://docs.tensorgrid.run",
    apiBase: "https://api.tensorgrid.run",
    summary: "Live GPU offers across many clouds, billed per second from the moment the machine is ready.",
  },
  latens: {
    slug: "latens",
    name: "Latens",
    website: "https://latens.trade",
    docs: "https://latens.trade/docs",
    apiBase: "https://latens.trade",
    summary: "Normalized offers from Vast.ai, Runpod, Vultr and other clouds, rented in whole hours.",
  },
  idlex: {
    slug: "idlex",
    name: "idlex",
    website: "https://www.idlex.network",
    docs: "https://www.idlex.network/docs",
    apiBase: "https://www.idlex.network",
    summary: "Community GPUs that run AI jobs, charged per job and only after the result is checked.",
  },
};

export const MARKETPLACE_SLUGS = Object.keys(MARKETPLACES) as MarketplaceSlug[];

export function isMarketplaceSlug(value: string): value is MarketplaceSlug {
  return (MARKETPLACE_SLUGS as string[]).includes(value);
}

/** On-chain marketplace id: keccak256 of the slug, e.g. keccak256("tensorgrid"). */
export function marketplaceId(slug: MarketplaceSlug): Hex {
  return keccak256(toBytes(slug));
}

/** Reverse lookup from an on-chain marketplace id. */
export function marketplaceFromId(id: Hex): MarketplaceSlug | undefined {
  const lower = id.toLowerCase();
  return MARKETPLACE_SLUGS.find((slug) => marketplaceId(slug).toLowerCase() === lower);
}
