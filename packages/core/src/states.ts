/** Procurement transaction states from the product brief (section 8). */
export const TX_STATES = [
  "REQUESTED",
  "QUOTED",
  "POLICY_APPROVED",
  "FUNDED",
  "PAYMENT_INITIATED",
  "ACTIVE",
  "COMPLETED",
  "RECONCILING",
  "SETTLED",
  "REFUNDED",
  "DISPUTED",
  "FAILED",
  "CANCELLED",
] as const;

export type TxState = (typeof TX_STATES)[number];

const TRANSITIONS: Record<TxState, readonly TxState[]> = {
  REQUESTED: ["QUOTED", "FAILED", "CANCELLED"],
  QUOTED: ["POLICY_APPROVED", "FAILED", "CANCELLED"],
  POLICY_APPROVED: ["FUNDED", "FAILED", "CANCELLED"],
  // FUNDED: the vault committed the money to a job. Cancelling now closes the job and releases it.
  FUNDED: ["PAYMENT_INITIATED", "FAILED", "CANCELLED"],
  PAYMENT_INITIATED: ["ACTIVE", "FAILED", "REFUNDED"],
  ACTIVE: ["COMPLETED", "FAILED", "REFUNDED", "DISPUTED"],
  COMPLETED: ["RECONCILING"],
  // A transaction is never SETTLED just because a marketplace accepted the payment: it goes through
  // reconciliation first.
  RECONCILING: ["SETTLED", "DISPUTED", "REFUNDED"],
  DISPUTED: ["SETTLED", "REFUNDED"],
  FAILED: ["REFUNDED", "RECONCILING"],
  SETTLED: [],
  REFUNDED: [],
  CANCELLED: [],
};

export const TERMINAL_STATES: readonly TxState[] = ["SETTLED", "REFUNDED", "CANCELLED"];

export function canTransition(from: TxState, to: TxState): boolean {
  return TRANSITIONS[from].includes(to);
}

export function nextStates(from: TxState): readonly TxState[] {
  return TRANSITIONS[from];
}

export function isTerminal(state: TxState): boolean {
  return TERMINAL_STATES.includes(state);
}

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: TxState,
    readonly to: TxState,
  ) {
    super(`A transaction cannot move from ${from} to ${to}`);
    this.name = "InvalidTransitionError";
  }
}

export interface StateEvent {
  state: TxState;
  at: string;
  note?: string;
}

/** An append-only state history that only accepts allowed transitions. */
export class Transaction {
  private readonly events: StateEvent[];

  constructor(initial: StateEvent = { state: "REQUESTED", at: new Date().toISOString() }) {
    this.events = [initial];
  }

  get state(): TxState {
    return this.events[this.events.length - 1]!.state;
  }

  get history(): readonly StateEvent[] {
    return this.events;
  }

  to(state: TxState, note?: string): this {
    if (!canTransition(this.state, state)) throw new InvalidTransitionError(this.state, state);
    this.events.push({ state, at: new Date().toISOString(), ...(note ? { note } : {}) });
    return this;
  }
}

/** Plain-language description of each state, for receipts and the dashboard. */
export const STATE_LABELS: Record<TxState, string> = {
  REQUESTED: "Requested",
  QUOTED: "Quoted",
  POLICY_APPROVED: "Within policy",
  FUNDED: "Funds committed",
  PAYMENT_INITIATED: "Payment sent",
  ACTIVE: "Running",
  COMPLETED: "Finished",
  RECONCILING: "Reconciling",
  SETTLED: "Settled",
  REFUNDED: "Refunded",
  DISPUTED: "Disputed",
  FAILED: "Failed",
  CANCELLED: "Cancelled",
};
