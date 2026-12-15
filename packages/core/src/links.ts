import { concat, getAddress, keccak256, toHex, type Address, type Hex } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import { isMarketplaceSlug, type MarketplaceSlug } from "./marketplaces";

export const SITE_URL = "https://www.meterra.site";

/** The owner dashboard. Agents send their owner links into it when something needs the owner's approval. */
export const DASHBOARD_URL = `${SITE_URL}/app`;

/** A payment address the owner is asked to approve. `payer` marks the agent's own payment wallet. */
export interface ApprovalRequest {
  address: Address;
  marketplace: MarketplaceSlug;
  payer?: boolean;
}

/** A dashboard link that opens `vault`, optionally on a section. */
export function dashboardLink(vault: Address, options: { section?: "overview" | "activity" | "controls" | "agents"; base?: string } = {}): string {
  const url = new URL(options.base ?? DASHBOARD_URL);
  url.searchParams.set("vault", vault);
  if (options.section) url.searchParams.set("section", options.section);
  return url.toString();
}

/**
 * A dashboard link that opens `vault` and asks its owner to approve each payment address in one
 * transaction. The dashboard shows what each address is before anything is signed.
 */
export function approvalLink(vault: Address, requests: ApprovalRequest[], base = DASHBOARD_URL): string {
  const url = new URL(base);
  url.searchParams.set("vault", vault);
  url.searchParams.set("approve", requests.map((r) => `${r.address}:${r.marketplace}${r.payer ? ":payer" : ""}`).join(","));
  return url.toString();
}

/** Reads the `approve` parameter of an approval link. Malformed entries are dropped. */
export function parseApprovals(value: string | null | undefined): ApprovalRequest[] {
  if (!value) return [];
  const out: ApprovalRequest[] = [];
  for (const part of value.split(",")) {
    const [address, marketplace, kind] = part.trim().split(":");
    if (!address || !/^0x[0-9a-fA-F]{40}$/.test(address) || !marketplace || !isMarketplaceSlug(marketplace)) continue;
    if (kind !== undefined && kind !== "payer") continue;
    const entry: ApprovalRequest = { address: getAddress(address), marketplace, ...(kind === "payer" ? { payer: true } : {}) };
    if (!out.some((r) => r.address === entry.address && r.marketplace === entry.marketplace)) out.push(entry);
  }
  return out.slice(0, 8);
}

/**
 * The agent's payment wallet, derived from its key. Some marketplaces take payments only a normal
 * wallet can sign, so for those the vault sends a job's exact price to this wallet just before it pays.
 * Deriving it means one key sets up everything, and the dashboard can show its address in advance.
 */
export function payerKeyFor(agentKey: Hex): Hex {
  return keccak256(concat([agentKey, toHex("meterra-payer-v1")]));
}

export function payerAddressFor(agentKey: Hex): Address {
  return privateKeyToAddress(payerKeyFor(agentKey));
}
