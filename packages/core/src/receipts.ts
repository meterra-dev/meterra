import { keccak256, toBytes, type Address, type Hex } from "viem";
import type { MarketplaceSlug } from "./marketplaces.js";
import { marketplaceId } from "./marketplaces.js";
import { gpuId } from "./gpu.js";
import type { TxState } from "./states.js";
import type { Reconciliation } from "./reconcile.js";

/**
 * Meterra's standard receipt for one procurement transaction (brief section 21.5). The full receipt
 * stays off chain; its hash goes on chain as the job's evidence, so anyone holding the receipt can
 * prove it matches the vault's record without the vault publishing workload details.
 */
export interface MeterraReceipt {
  version: 1;
  chainId: number;
  vault: Address;
  jobId: string;
  agent: Address;
  marketplace: MarketplaceSlug;
  marketplaceId: Hex;
  gpu: string;
  gpuId: Hex;
  quoteRef: Hex | null;
  nativeId: string | null;
  hourlyRate: string;
  committed: string;
  paid: string;
  refunded: string;
  deliveredSeconds: number | null;
  deliveredValue: string;
  fee: string;
  state: TxState;
  reconciliation: { status: Reconciliation["status"]; discrepancies: string[]; sources: string[] } | null;
  /** Hashes of the marketplace receipt, payment transactions and watcher logs this receipt rests on. */
  evidence: { kind: string; ref: string }[];
  openedAt: string;
  closedAt: string | null;
  issuedAt: string;
}

export interface ReceiptInput {
  chainId?: number;
  vault: Address;
  jobId: bigint | number | string;
  agent: Address;
  marketplace: MarketplaceSlug;
  gpu: string;
  quoteRef?: Hex | null;
  nativeId?: string | null;
  hourlyRate: bigint;
  committed: bigint;
  paid: bigint;
  refunded?: bigint;
  fee?: bigint;
  state: TxState;
  reconciliation?: Reconciliation | null;
  evidence?: { kind: string; ref: string }[];
  openedAt: string;
  closedAt?: string | null;
  issuedAt?: string;
}

export function buildReceipt(input: ReceiptInput): MeterraReceipt {
  const r = input.reconciliation ?? null;
  return {
    version: 1,
    chainId: input.chainId ?? 4663,
    vault: input.vault,
    jobId: input.jobId.toString(),
    agent: input.agent,
    marketplace: input.marketplace,
    marketplaceId: marketplaceId(input.marketplace),
    gpu: input.gpu,
    gpuId: gpuId(input.gpu),
    quoteRef: input.quoteRef ?? null,
    nativeId: input.nativeId ?? null,
    hourlyRate: input.hourlyRate.toString(),
    committed: input.committed.toString(),
    paid: input.paid.toString(),
    refunded: (input.refunded ?? 0n).toString(),
    deliveredSeconds: r?.deliveredSeconds ?? null,
    deliveredValue: (r?.deliveredValue ?? 0n).toString(),
    fee: (input.fee ?? 0n).toString(),
    state: input.state,
    reconciliation: r ? { status: r.status, discrepancies: r.discrepancies.map((d) => `${d.code}: ${d.detail}`), sources: r.sources } : null,
    evidence: input.evidence ?? [],
    openedAt: input.openedAt,
    closedAt: input.closedAt ?? null,
    issuedAt: input.issuedAt ?? new Date().toISOString(),
  };
}

/** JSON with object keys sorted at every level, so the same receipt always hashes the same. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
        .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

/** The receipt hash stored on chain as the job's evidence. `issuedAt` is left out so re-issuing a receipt keeps its hash. */
export function receiptHash(receipt: MeterraReceipt): Hex {
  const { issuedAt: _issuedAt, ...stable } = receipt;
  return keccak256(toBytes(canonicalJson(stable)));
}

/** True when `receipt` is the one the vault recorded. */
export function verifyReceipt(receipt: MeterraReceipt, onchainEvidence: Hex): boolean {
  return receiptHash(receipt).toLowerCase() === onchainEvidence.toLowerCase();
}
