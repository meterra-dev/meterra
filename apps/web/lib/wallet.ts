"use client";

import {
  BaseError,
  ContractFunctionRevertedError,
  UserRejectedRequestError,
  createPublicClient,
  createWalletClient,
  custom,
  getAddress,
  http,
  numberToHex,
  type Address,
  type EIP1193Provider,
  type Hex,
} from "viem";
import { robinhoodChain, robinhoodTestnet } from "@meterra/core";

export const CHAIN = process.env.NEXT_PUBLIC_METERRA_NETWORK === "testnet" ? robinhoodTestnet : robinhoodChain;

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

let chosen: EIP1193Provider | null = null;

/** Uses `provider` (a browser wallet or WalletConnect) for every wallet call from now on. */
export function setWalletProvider(provider: EIP1193Provider | null): void {
  chosen = provider;
}

export function getProvider(): EIP1193Provider | null {
  if (chosen) return chosen;
  return typeof window !== "undefined" && window.ethereum ? window.ethereum : null;
}

/** A message written for the person, as opposed to a raw error from a wallet or the browser. */
export class WalletProblem extends Error {}

/** Wallets answer with an array, a single address, or occasionally nothing. */
function firstAccount(answer: unknown): Address | null {
  const list = Array.isArray(answer) ? answer : typeof answer === "string" ? [answer] : [];
  const first = list.find((a): a is string => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a));
  // Lowercase first: a wallet that returns a badly checksummed address would otherwise be rejected.
  return first ? getAddress(first.toLowerCase()) : null;
}

export async function requestAccount(): Promise<Address> {
  const provider = getProvider();
  if (!provider) throw new WalletProblem("No wallet found on this device. Open this page in your wallet's browser, or choose WalletConnect.");
  const account = firstAccount(await provider.request({ method: "eth_requestAccounts" }));
  if (!account) throw new WalletProblem("Your wallet did not share an account. Unlock it and try again.");
  return account;
}

export async function currentAccount(): Promise<Address | null> {
  const provider = getProvider();
  if (!provider) return null;
  try {
    return firstAccount(await provider.request({ method: "eth_accounts" }));
  } catch {
    return null;
  }
}

/** The wallet's current chain as a number. Wallets answer with hex ("0x1237"), a decimal string or a number. */
export function parseChainId(answer: unknown): number | null {
  if (typeof answer === "number" && Number.isFinite(answer)) return answer;
  if (typeof answer === "bigint") return Number(answer);
  if (typeof answer === "string") {
    const t = answer.trim();
    const n = /^0x[0-9a-f]+$/i.test(t) ? parseInt(t, 16) : /^\d+$/.test(t) ? parseInt(t, 10) : NaN;
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Switches the wallet to Robinhood Chain, adding the network first if the wallet does not know it. */
export async function ensureChain(): Promise<void> {
  const provider = getProvider();
  if (!provider) throw new WalletProblem("No wallet found on this device. Open this page in your wallet's browser, or choose WalletConnect.");
  const chainId = numberToHex(CHAIN.id);
  const current = parseChainId(await provider.request({ method: "eth_chainId" }).catch(() => null));
  if (current === CHAIN.id) return;
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  } catch (error) {
    if ((error as { code?: number }).code !== 4902) throw error;
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId,
          chainName: CHAIN.name,
          nativeCurrency: CHAIN.nativeCurrency,
          rpcUrls: [...CHAIN.rpcUrls.default.http],
          blockExplorerUrls: [CHAIN.blockExplorers!.default.url],
        },
      ],
    });
  }
}

/** Reads go straight to Robinhood Chain, so they work whatever network or wallet app is connected. */
const reader = createPublicClient({ chain: CHAIN, transport: http(undefined, { retryCount: 2 }) });

export function clients(account: Address) {
  const provider = getProvider();
  if (!provider) throw new WalletProblem("Your wallet is no longer connected. Connect it again.");
  return {
    wallet: createWalletClient({ chain: CHAIN, transport: custom(provider), account }),
    public: reader,
  };
}

const REVERT_MESSAGES: Record<string, string> = {
  NotVaultOwner: "Only the vault's owner can add backup funding to it.",
  TooManyFundingSources: "A vault can use at most three backup funding sources. Turn one off first.",
  InvalidFundingSource: "That source was not made for this vault.",
  WouldExceedLtv: "Taking that much collateral out would leave the loan too close to liquidation. Pay it back first or take out less.",
  LtvTooHigh: "That borrowing limit is too close to the market's liquidation point.",
  WrongLoanToken: "That Morpho market does not lend USDG.",
  NotController: "Only the identity's owner can do this on Priors.",
  NotOwnerOf: "Only the identity's owner can do this on Priors.",
  LineTooSmall: "That deposit is too small for a Priors line. Deposit more.",
  TokenCapReached: "Priors has reached its limit of lines for that token. Try another token or a smaller amount.",
  AssetNotAccepted: "Priors does not accept that token for lines.",
  LendingHeld: "Priors has paused new lines on that token for now. Try again later or pick another token.",
  PriceUnavailable: "Priors cannot read a fresh price for that token right now. Try again later.",
  NoFeeRoom: "Priors cannot back a new line of that size right now. Try a smaller amount later.",
  PositionOpen: "This identity already has a stock line open on Priors.",
  NotEligible: "Priors does not allow this identity to open a stock line.",
  VaultPaused: "Priors has paused new stock lines for now.",
  NotOwner: "Only the vault's owner can do this.",
  NotAgent: "That address is not an active agent on this vault.",
  IsFrozen: "The vault is frozen. Unfreeze it first.",
  ZeroAmount: "Enter an amount above zero.",
  ZeroAddress: "Enter a valid address.",
  InsufficientAvailable: "There is not enough uncommitted USDG in the vault for that.",
  InvalidDestination: "That address cannot be a payment destination: it is the vault, USDG, your own wallet or empty.",
  DelayTooLong: "The waiting period can be at most 30 days.",
  CannotSweepUsdg: "USDG can only leave through a withdrawal.",
  WrongJobStatus: "That job is not in a state that allows this.",
  NotJobAgentOrOwner: "Only the job's agent or the owner can do this.",
};

const CANCELLED = "You cancelled the request in your wallet.";
const UNEXPECTED = "Your wallet answered in a way this page did not expect. Try again, or connect with WalletConnect instead.";

/**
 * Turns wallet and contract errors into one plain sentence for the person. Raw technical errors are never shown:
 * they go to the browser console for debugging, and the person gets a message they can act on.
 */
export function explainError(error: unknown): string {
  if (error instanceof WalletProblem) return error.message;
  if (typeof console !== "undefined") console.error("[meterra]", error);
  const code = (error as { code?: number })?.code;
  if (code === 4001) return CANCELLED;
  if (code === 4100) return "Your wallet has not allowed this page yet. Open your wallet, approve the connection and try again.";
  if (code === 4902) return `Your wallet does not know ${CHAIN.name}. Add it in your wallet, then try again.`;
  if (code === -32002) return "Your wallet already has a request waiting. Open your wallet to answer it.";
  if (error instanceof BaseError) {
    if (error.walk((e) => e instanceof UserRejectedRequestError)) return CANCELLED;
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      if (name && REVERT_MESSAGES[name]) return REVERT_MESSAGES[name];
<<<<<<< HEAD
      if (name) return `The contract refused: ${name}.`;
=======
      return "The contract refused this transaction. Nothing was sent and no fee was charged.";
>>>>>>> main
    }
    const text = `${error.shortMessage} ${error.details ?? ""}`;
    if (/insufficient funds/i.test(text)) return `Your wallet does not have enough ETH on ${CHAIN.name} for the network fee.`;
    if (/chain|network/i.test(text) && /mismatch|does not match|switch/i.test(text)) return `Switch your wallet to ${CHAIN.name} and try again.`;
    if (/http request failed|fetch|timed? ?out|network error/i.test(text)) return `Could not reach ${CHAIN.name} just now. Check your connection and try again.`;
    return "Something went wrong talking to your wallet. Try again; if it keeps happening, reload the page.";
  }
  return UNEXPECTED;
}

export function shortAddress(a: string): string {
  return `${a.slice(0, 6)}...${a.slice(-4)}`;
}

export function txUrl(hash: Hex): string {
  return `${CHAIN.blockExplorers!.default.url}/tx/${hash}`;
}

export function addressUrl(address: string): string {
  return `${CHAIN.blockExplorers!.default.url}/address/${address}`;
}

/** localStorage that never throws (private windows, disabled storage). */
export const store = {
  get(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string | null) {
    try {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    } catch {
      // Storage unavailable: the choice simply is not remembered.
    }
  },
};
