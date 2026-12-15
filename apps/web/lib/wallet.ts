"use client";

import {
  BaseError,
  ContractFunctionRevertedError,
  UserRejectedRequestError,
  createPublicClient,
  createWalletClient,
  custom,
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

export async function requestAccount(): Promise<Address> {
  const provider = getProvider();
  if (!provider) throw new Error("No browser wallet found. Install a wallet such as MetaMask or Rabby, then reload this page.");
  const accounts = (await provider.request({ method: "eth_requestAccounts" })) as Address[];
  if (!accounts[0]) throw new Error("Your wallet did not share an account.");
  return accounts[0];
}

export async function currentAccount(): Promise<Address | null> {
  const provider = getProvider();
  if (!provider) return null;
  const accounts = (await provider.request({ method: "eth_accounts" })) as Address[];
  return accounts[0] ?? null;
}

/** Switches the wallet to Robinhood Chain, adding the network first if the wallet does not know it. */
export async function ensureChain(): Promise<void> {
  const provider = getProvider();
  if (!provider) throw new Error("No browser wallet found.");
  const chainId = numberToHex(CHAIN.id);
  const current = (await provider.request({ method: "eth_chainId" })) as string;
  if (current.toLowerCase() === chainId) return;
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

export function clients(account: Address) {
  const provider = getProvider();
  if (!provider) throw new Error("No browser wallet found.");
  return {
    wallet: createWalletClient({ chain: CHAIN, transport: custom(provider), account }),
    public: createPublicClient({ chain: CHAIN, transport: custom(provider) }),
  };
}

const REVERT_MESSAGES: Record<string, string> = {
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

/** Turns wallet and contract errors into one plain sentence. */
export function explainError(error: unknown): string {
  if (error instanceof BaseError) {
    if (error.walk((e) => e instanceof UserRejectedRequestError)) return "You cancelled the request in your wallet.";
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      if (name && REVERT_MESSAGES[name]) return REVERT_MESSAGES[name];
      if (name) return `The vault refused: ${name}.`;
    }
    return error.shortMessage;
  }
  const code = (error as { code?: number })?.code;
  if (code === 4001) return "You cancelled the request in your wallet.";
  return (error as Error)?.message ?? "Something went wrong.";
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
