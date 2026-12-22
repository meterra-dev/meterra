import type { Address } from "viem";
import { FACTORY_ADDRESS, FUNDING_FACTORY_ADDRESS, LENDING_ADDRESSES } from "@meterra/core/deployments";
import { SITE_URL } from "@meterra/core/links";

export const SITE = {
  name: "Meterra",
  description:
    "An onchain spending vault with automatic backup credit so AI agents can pay for compute without running dry or overspending.",
  // Deployed builds always name the real domain, so links and previews never point at a Vercel address.
  // VERCEL is only visible to the server, so the browser bundle goes by NODE_ENV, which both sides see.
  url: process.env.NEXT_PUBLIC_SITE_URL ?? (process.env.VERCEL || process.env.NODE_ENV === "production" ? SITE_URL : "http://localhost:3000"),
  github: "https://github.com/meterra-dev/meterra",
  issues: "https://github.com/meterra-dev/meterra/issues",
  npm: "https://www.npmjs.com/package/meterra",
  legalUpdated: "December 14, 2026",
};

export const NETWORK: "mainnet" | "testnet" = process.env.NEXT_PUBLIC_METERRA_NETWORK === "testnet" ? "testnet" : "mainnet";

// An explicit setting wins; otherwise the factory deployed for this network.
const rawFactory = process.env.NEXT_PUBLIC_METERRA_FACTORY?.trim() || FACTORY_ADDRESS[NETWORK === "testnet" ? 46630 : 4663];
/** The deployed MeterraFactory. Without one, the dashboard can read vaults but not create them. */
export const FACTORY: Address | null = rawFactory && /^0x[0-9a-fA-F]{40}$/.test(rawFactory) ? (rawFactory as Address) : null;

export const CHAIN_ID = NETWORK === "testnet" ? 46630 : 4663;

const rawFunding = process.env.NEXT_PUBLIC_METERRA_FUNDING_FACTORY?.trim() || FUNDING_FACTORY_ADDRESS[CHAIN_ID];
/** The deployed backup-funding factory. Without one, the dashboard shows backup funding but cannot add it. */
export const FUNDING_FACTORY: Address | null = rawFunding && /^0x[0-9a-fA-F]{40}$/.test(rawFunding) ? (rawFunding as Address) : null;

/** Morpho and Priors on this network, when backup funding can use them. */
export const LENDING = LENDING_ADDRESSES[CHAIN_ID] ?? null;

/** Where the main call to action leads. Until the factory is live, a visitor can connect an agent but not open a vault. */
/** The page's main action: a new visitor's next step is a vault of their own. */
export const PRIMARY_CTA = FACTORY ? { href: "/app", label: "Create a vault" } : { href: "/#connect", label: "Connect an agent" };

/** The header's button, for people coming back to a vault they already have. */
export const HEADER_CTA = FACTORY ? { href: "/app", label: "Dashboard" } : PRIMARY_CTA;

export const RPC_URL = process.env.METERRA_RPC_URL || undefined;

/** WalletConnect (Reown) project for phone and desktop wallets. Public by design; the dashboard limits it to this site's domains. */
export const WALLETCONNECT_PROJECT_ID = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim() || "152f2029bcad99c7cde66fc9958b8f2d";
