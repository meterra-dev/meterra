import type { Address } from "viem";

export const SITE = {
  name: "Meterra",
  description:
    "Let AI agents rent GPUs on TensorGrid, Latens and idlex, paid as compute is delivered from a capped USDG vault on Robinhood Chain that only you control.",
  url:
    process.env.NEXT_PUBLIC_SITE_URL ??
    (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000"),
  github: "https://github.com/meterra-dev/meterra",
  issues: "https://github.com/meterra-dev/meterra/issues",
  npm: "https://www.npmjs.com/package/meterra",
  legalUpdated: "December 14, 2026",
};

export const NETWORK: "mainnet" | "testnet" = process.env.NEXT_PUBLIC_METERRA_NETWORK === "testnet" ? "testnet" : "mainnet";

const rawFactory = process.env.NEXT_PUBLIC_METERRA_FACTORY?.trim();
/** The deployed MeterraFactory. Until it is set, the dashboard can read vaults but not create them. */
export const FACTORY: Address | null = rawFactory && /^0x[0-9a-fA-F]{40}$/.test(rawFactory) ? (rawFactory as Address) : null;

/** Where the main call to action leads. Until the factory is live, a visitor can connect an agent but not open a vault. */
export const PRIMARY_CTA = FACTORY ? { href: "/app", label: "Open dashboard" } : { href: "/#connect", label: "Connect an agent" };

export const PREVIEW_NOTE =
  "Meterra is a public preview. The vault contracts are open source and tested, but have not had an independent audit. Marketplace connections quote live prices and have not yet completed a paid run through Meterra.";

export const RPC_URL = process.env.METERRA_RPC_URL || undefined;
