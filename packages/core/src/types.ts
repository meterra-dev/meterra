import type { Address, Hex } from "viem";
import type { MarketplaceSlug } from "./marketplaces.js";
import type { NormalizedGpu } from "./gpu.js";

/** How well a marketplace supports an operation, as far as Meterra has verified it. */
export type Support = "supported" | "unsupported" | "unverified";

/** How a marketplace takes money. */
export type PaymentModel =
  /** x402 `exact`: the payer signs an EIP-3009 USDG authorization, the marketplace's relayer submits it. */
  | "x402_exact"
  /** The payer sends USDG on chain and hands the marketplace the transaction hash. */
  | "transfer_tx"
  /** The buyer keeps a prepaid balance with the marketplace and spends from it with an API key. */
  | "prepaid_credits";

export type Billing = "per_second" | "per_hour" | "per_job";

/** When the buyer's money is exposed. */
export type Exposure = "full_upfront" | "held_then_metered" | "after_verification";

export type WorkloadType = "ssh" | "container" | "api_job";

export interface Capabilities {
  offers: Support;
  quote: Support;
  availability: Support;
  rental: Support;
  job: Support;
  status: Support;
  stop: Support;
  paymentStatus: Support;
  receipt: Support;
  refundStatus: Support;
  billing: Billing;
  paymentModels: PaymentModel[];
  /** Whether a Meterra vault, a smart contract, can pay this marketplace directly. */
  vaultPayment: Support;
  exposure: Exposure;
  /** Minutes after which a GPU that never started is refunded, when the marketplace states one. */
  startRefundMinutes: number | null;
  refundTerms: string;
  /** Facts and open questions an owner should know before approving this marketplace. */
  notes: string[];
}

export interface Offer {
  /** Meterra offer id: `<marketplace>:<marketplace offer id>`. */
  id: string;
  marketplace: MarketplaceSlug;
  nativeId: string;
  gpu: NormalizedGpu;
  gpuLabel: string;
  gpuCount: number;
  vramGb: number | null;
  /** What the buyer pays per hour for the whole offer (all GPUs), in USDG base units. */
  hourlyRate: bigint;
  /** Per GPU, in USDG base units. */
  hourlyRatePerGpu: bigint;
  pricingUnit: "hour" | "second" | "job";
  billing: Billing;
  availability: "available" | "limited" | "unavailable" | "unknown";
  location: string | null;
  startupMinutes: { min: number; max: number } | null;
  minDurationMinutes: number;
  maxDurationMinutes: number | null;
  paymentModels: PaymentModel[];
  refundTerms: string;
  workloadTypes: WorkloadType[];
  rentable: boolean;
  notRentableReason: string | null;
  provider: string | null;
  fetchedAt: string;
}

export interface OfferQuery {
  /** GPU key or label, e.g. "H100" or "RTX 4090". */
  gpu?: string;
  /** Highest hourly price for the whole offer, in USDG base units. */
  maxHourlyRate?: bigint;
  minVramGb?: number;
  gpuCount?: number;
  marketplaces?: MarketplaceSlug[];
  /** Hide offers that cannot be rented right now. */
  rentableOnly?: boolean;
  limit?: number;
}

export interface QuoteRequest {
  offer: Offer;
  durationMinutes: number;
  /** Address the marketplace should treat as the buyer: the vault or a payer wallet. */
  payer: Address;
  sshPublicKey?: string;
  dockerImage?: string;
}

export interface Quote {
  offerId: string;
  marketplace: MarketplaceSlug;
  /** Total the marketplace will charge up front or hold, in USDG base units. */
  total: bigint;
  hourlyRate: bigint;
  /** Minutes the marketplace will bill, after its own rounding (whole hours on some). */
  billedMinutes: number;
  paymentModel: PaymentModel;
  /** Where the payment goes, when the marketplace says. */
  payTo: Address | null;
  nativeQuoteId: string | null;
  expiresAt: string | null;
  exposure: Exposure;
  refundTerms: string;
  /** Meterra's fee estimate on this amount if it is fully delivered. */
  meterraFee: bigint;
  /** Marketplace-specific data needed to complete the purchase. */
  context: Record<string, unknown>;
}

/** A started rental or job, with whatever the marketplace returned to manage it later. */
export interface ExecutionHandle {
  marketplace: MarketplaceSlug;
  kind: "rental" | "job";
  nativeId: string;
  /** Secret needed to read or stop this rental (rental token, API key reference). Never logged. */
  accessToken?: string;
  startedAt: string;
}

export type ExecutionState = "pending" | "starting" | "running" | "verifying" | "completed" | "stopped" | "failed" | "refunded" | "unknown";

export interface ExecutionStatus {
  state: ExecutionState;
  /** Seconds the marketplace says it has billed or will bill. */
  billedSeconds: number | null;
  /** Seconds the machine or job has actually been running, by the marketplace's account. */
  runtimeSeconds: number | null;
  charged: bigint | null;
  connect: { ssh?: string; url?: string } | null;
  endsAt: string | null;
  output: { text?: string; url?: string } | null;
  raw: unknown;
}

export interface StopResult {
  stopped: boolean;
  charged: bigint | null;
  refunded: bigint | null;
  /** Where unused money goes: back on chain or as marketplace credit. */
  refundTo: "onchain" | "marketplace_credit" | "none" | "unknown";
  raw: unknown;
}

export interface MarketplaceReceipt {
  marketplace: MarketplaceSlug;
  nativeId: string;
  amount: bigint | null;
  billedSeconds: number | null;
  gpuLabel: string | null;
  /** True when the marketplace signed this receipt and the signature was checked. */
  signatureVerified: boolean;
  raw: unknown;
}

export interface ConnectorHealth {
  marketplace: MarketplaceSlug;
  ok: boolean;
  latencyMs: number | null;
  checkedAt: string;
  detail: string;
}

/** Where a marketplace's money for one purchase should go and how. Produced by a connector. */
export interface PaymentInstruction {
  model: PaymentModel;
  payTo: Address;
  amount: bigint;
  /** For x402: the EIP-712 typed data to sign. */
  typedData?: unknown;
  context: Record<string, unknown>;
}

/** Proof of a completed payment that a connector hands back to the marketplace. */
export interface PaymentProof {
  model: PaymentModel;
  txHash?: Hex;
  signature?: Hex;
  authorization?: Record<string, string>;
  payer: Address;
}
