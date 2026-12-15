"use client";

import type { EIP1193Provider } from "viem";
import { CHAIN, setWalletProvider, store } from "./wallet";
import { WALLETCONNECT_PROJECT_ID } from "./site";

/** A browser wallet announced through EIP-6963, so several installed wallets can each be picked. */
export interface BrowserWallet {
  id: string;
  name: string;
  icon: string;
  provider: EIP1193Provider;
}

interface AnnounceEvent extends Event {
  detail: { info: { uuid: string; name: string; icon: string; rdns: string }; provider: EIP1193Provider };
}

/** Lists the browser wallets on this page, falling back to window.ethereum for wallets without EIP-6963. */
export function findBrowserWallets(waitMs = 250): Promise<BrowserWallet[]> {
  return new Promise((resolve) => {
    if (typeof window === "undefined") return resolve([]);
    const found = new Map<string, BrowserWallet>();
    const onAnnounce = (e: Event) => {
      const { info, provider } = (e as AnnounceEvent).detail ?? {};
      if (!info?.rdns || !provider) return;
      const icon = typeof info.icon === "string" && /^data:image\/(svg\+xml|png|webp|jpeg)[;,]/.test(info.icon) ? info.icon : "";
      found.set(info.rdns, { id: info.rdns, name: String(info.name).slice(0, 40), icon, provider });
    };
    window.addEventListener("eip6963:announceProvider", onAnnounce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    setTimeout(() => {
      window.removeEventListener("eip6963:announceProvider", onAnnounce);
      const list = [...found.values()];
      if (list.length === 0 && window.ethereum) list.push({ id: "injected", name: "Browser wallet", icon: "", provider: window.ethereum });
      resolve(list);
    }, waitMs);
  });
}

export const walletConnectEnabled = WALLETCONNECT_PROJECT_ID.length > 0;

type WcProvider = EIP1193Provider & { connect: () => Promise<void>; disconnect: () => Promise<void>; accounts: string[]; session?: unknown };
let wc: Promise<WcProvider> | null = null;

/** Loads WalletConnect only when someone uses it, so the dashboard stays light for everyone else. */
function walletConnect(): Promise<WcProvider> {
  wc ??= import("@walletconnect/ethereum-provider").then(
    ({ EthereumProvider }) =>
      EthereumProvider.init({
        projectId: WALLETCONNECT_PROJECT_ID,
        optionalChains: [CHAIN.id],
        rpcMap: { [CHAIN.id]: CHAIN.rpcUrls.default.http[0]! },
        showQrModal: true,
        qrModalOptions: { themeMode: "dark", themeVariables: { "--wcm-accent-color": "#3debb0", "--wcm-background-color": "#0b1512" } } as never,
        metadata: {
          name: "Meterra",
          description: "GPU budgets for AI agents on Robinhood Chain",
          // The page's own origin, which is what wallets and the relay compare against.
          url: window.location.origin,
          icons: [`${window.location.origin}/icon-192.png`],
        },
      }) as unknown as Promise<WcProvider>,
  );
  return wc;
}

/** Shows the WalletConnect QR code (or wallet list on a phone) and connects. */
export async function connectWalletConnect(): Promise<EIP1193Provider> {
  const provider = await walletConnect();
  if (!provider.session) await provider.connect();
  setWalletProvider(provider);
  store.set("meterra.wallet", "walletconnect");
  return provider;
}

export function chooseBrowserWallet(wallet: BrowserWallet): void {
  setWalletProvider(wallet.provider);
  store.set("meterra.wallet", wallet.id);
}

/** Restores the wallet chosen on an earlier visit, without asking anything. Returns null if there is none. */
export async function restoreWallet(): Promise<EIP1193Provider | null> {
  const id = store.get("meterra.wallet");
  if (!id || id === "off") return null;
  if (id === "walletconnect") {
    if (!walletConnectEnabled) return null;
    try {
      const provider = await walletConnect();
      if (!provider.session || provider.accounts.length === 0) return null;
      setWalletProvider(provider);
      return provider;
    } catch {
      return null;
    }
  }
  const match = (await findBrowserWallets()).find((w) => w.id === id);
  if (!match) return null;
  setWalletProvider(match.provider);
  return match.provider;
}

/** Forgets the chosen wallet, and ends a WalletConnect session so the phone shows it as disconnected. */
export async function forgetWallet(): Promise<void> {
  if (store.get("meterra.wallet") === "walletconnect" && wc) {
    try {
      await (await wc).disconnect();
    } catch {
      // Already gone.
    }
  }
  // Remembered so the next visit does not reconnect by itself.
  store.set("meterra.wallet", "off");
  setWalletProvider(null);
}

/** True after the user disconnected, until they connect again. */
export function walletTurnedOff(): boolean {
  return store.get("meterra.wallet") === "off";
}
