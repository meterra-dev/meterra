import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Address, Hex } from "viem";
import type { ExecutionHandle, MarketplaceSlug, MeterraReceipt, Reconciliation, StateEvent, TxState } from "@meterra/core";

export interface PaymentRecord {
  txHash: Hex | null;
  amount: string;
  to: Address | null;
  route: PaymentRoute;
  at: string;
}

export type PaymentRoute = "vault_transfer" | "credits" | "x402_relay";

/** One procurement transaction as the agent's own machine remembers it. Amounts are base-unit strings. */
export interface TxRecord {
  id: string;
  kind: "rental" | "job";
  state: TxState;
  history: StateEvent[];
  marketplace: MarketplaceSlug;
  offerId: string | null;
  gpu: string | null;
  model: string | null;
  vault: Address;
  agent: Address;
  jobId: string | null;
  route: PaymentRoute;
  destination: Address | null;
  quote: {
    total: string;
    hourlyRate: string;
    billedMinutes: number;
    exposure: string;
    nativeQuoteId: string | null;
    meterraFee: string;
    refundTerms: string;
  } | null;
  committed: string;
  payments: PaymentRecord[];
  handle: ExecutionHandle | null;
  reconciliation: Omit<Reconciliation, "deliveredValue"> & { deliveredValue: string } | null;
  receipt: MeterraReceipt | null;
  receiptHash: Hex | null;
  closeTx: Hex | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TransactionStore {
  get(id: string): TxRecord | undefined;
  put(record: TxRecord): void;
  list(): TxRecord[];
}

export class MemoryStore implements TransactionStore {
  private readonly records = new Map<string, TxRecord>();
  get(id: string) {
    const r = this.records.get(id);
    return r ? structuredClone(r) : undefined;
  }
  put(record: TxRecord) {
    this.records.set(record.id, structuredClone(record));
  }
  list() {
    return [...this.records.values()].map((r) => structuredClone(r)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}

/**
 * Keeps transactions in a JSON file readable only by the current user, because records hold rental
 * access tokens. Writes go to a temporary file first, so a crash never leaves half a file behind.
 */
export class FileStore implements TransactionStore {
  constructor(private readonly file: string) {}

  static forVault(vault: Address, dir = process.env.METERRA_HOME ?? join(homedir(), ".meterra")): FileStore {
    return new FileStore(join(dir, vault.toLowerCase(), "transactions.json"));
  }

  private read(): Record<string, TxRecord> {
    if (!existsSync(this.file)) return {};
    try {
      return JSON.parse(readFileSync(this.file, "utf8")) as Record<string, TxRecord>;
    } catch (error) {
      throw new Error(`Could not read ${this.file}: ${(error as Error).message}`);
    }
  }

  get(id: string) {
    return this.read()[id];
  }

  put(record: TxRecord) {
    const all = this.read();
    all[record.id] = record;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
    try {
      chmodSync(this.file, 0o600);
    } catch {
      // Windows ignores POSIX modes; the file still sits in the user's own profile folder.
    }
  }

  list() {
    return Object.values(this.read()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}

/** A record safe to show an agent or a log: the rental access token is replaced by a marker. */
export function redact(record: TxRecord): TxRecord {
  if (!record.handle?.accessToken) return record;
  return { ...record, handle: { ...record.handle, accessToken: "[kept locally]" } };
}
