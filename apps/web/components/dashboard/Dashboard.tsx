"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { encodeFunctionData, formatUnits, getAddress, isAddress, type Address, type Hex } from "viem";
import { USDG_ADDRESS, dayOffsetFromTimezone, meterraFactoryAbi, meterraVaultAbi, parseApprovals, recommendedSetup, setupArgs, type ApprovalRequest } from "@meterra/core";
import { CHAIN, WalletProblem, clients, currentAccount, ensureChain, explainError, getProvider, requestAccount, shortAddress, store, txUrl } from "@/lib/wallet";
import { chooseBrowserWallet, connectWalletConnect, findBrowserWallets, forgetWallet, restoreWallet, walletConnectEnabled, walletTurnedOff, type BrowserWallet } from "@/lib/wallets";
import { WalletPicker } from "./WalletPicker";
import { Overview } from "./Overview";
import { Activity } from "./Activity";
import { Controls, type VaultCall } from "./Controls";
import { Agents } from "./Agents";
import { Approvals } from "./Approvals";
import { Funding } from "./Funding";
import { TextField, addressError } from "./ui";
import type { JobView, Runner, VaultView } from "./types";

type Tab = "overview" | "activity" | "controls" | "agents" | "backup";
const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "activity", label: "Activity" },
  { id: "controls", label: "Controls" },
  { id: "agents", label: "Agents" },
  { id: "backup", label: "Backup" },
];

type Toast = { kind: "pending" | "done" | "error"; text: string; hash?: Hex } | null;

const ERC20 = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ name: "o", type: "address" }, { name: "s", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "v", type: "uint256" }], outputs: [{ type: "bool" }] },
] as const;

const SECTIONS: readonly string[] = ["overview", "activity", "controls", "agents", "backup"];

export function Dashboard({ factory }: { factory: Address | null }) {
  const [account, setAccount] = useState<Address | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [vaultAddress, setVaultAddress] = useState<Address | null>(null);
  const [ownedVaults, setOwnedVaults] = useState<Address[] | null>(null);
  const [vault, setVault] = useState<VaultView | null>(null);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [jobs, setJobs] = useState<JobView[] | null>(null);
  const [jobsError, setJobsError] = useState<string | null>(null);
  const [walletUsdg, setWalletUsdg] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [toast, setToast] = useState<Toast>(null);
  const [lookup, setLookup] = useState("");
  const [lookupTouched, setLookupTouched] = useState(false);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [linkedAgent, setLinkedAgent] = useState<Address | null>(null);
  const [picker, setPicker] = useState<BrowserWallet[] | null>(null);
  const [providerTick, setProviderTick] = useState(0);
  const [vaultsFailed, setVaultsFailed] = useState(false);
  const [vaultsRetry, setVaultsRetry] = useState(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const isOwner = !!(account && vault && vault.owner.toLowerCase() === account.toLowerCase());

  // Restore the wallet chosen on an earlier visit, and a vault chosen earlier.
  useEffect(() => {
    void restoreWallet()
      .then(() => (walletTurnedOff() ? null : currentAccount()))
      .then((a) => {
        if (a) setAccount(getAddress(a));
        setProviderTick((t) => t + 1);
      })
      .catch(() => undefined);
    // A link from an agent names the vault, a section, and any payment addresses to approve.
    const params = new URLSearchParams(window.location.search);
    const linked = params.get("vault");
    const saved = linked && isAddress(linked) ? linked : store.get("meterra.vault");
    if (saved && isAddress(saved)) {
      setVaultAddress(getAddress(saved));
      store.set("meterra.vault", getAddress(saved));
    }
    const section = params.get("section");
    if (section && SECTIONS.includes(section)) setTab(section as Tab);
    setApprovals(parseApprovals(params.get("approve")));
    const agentParam = params.get("agent");
    if (agentParam && isAddress(agentParam)) {
      setLinkedAgent(getAddress(agentParam));
      setTab("agents");
    }
  }, []);

  // Follow account switches in whichever wallet is in use.
  useEffect(() => {
    const provider = getProvider();
    if (!provider?.on) return;
    const onAccounts = (accounts: string[]) => setAccount(typeof accounts?.[0] === "string" ? getAddress(accounts[0].toLowerCase()) : null);
    provider.on("accountsChanged", onAccounts as never);
    return () => provider.removeListener?.("accountsChanged", onAccounts as never);
  }, [providerTick]);

  const loadVault = useCallback(async (address: Address, quiet = false) => {
    if (!quiet) setVaultError(null);
    try {
      const res = await fetch(`/api/v1/vaults/${address}`, { cache: "no-store" });
      const body = await res.json();
      if (!res.ok) throw new WalletProblem(body?.error ?? `Could not read the vault (${res.status}).`);
      setVault(body as VaultView);
      setVaultError(null);
    } catch (error) {
      if (!quiet) {
        setVault(null);
        setVaultError(error instanceof WalletProblem ? error.message : "Could not reach Meterra just now. Check your connection; this page tries again on its own.");
      }
    }
    try {
      const res = await fetch(`/api/v1/vaults/${address}/jobs?limit=50`, { cache: "no-store" });
      const body = await res.json();
      if (!res.ok) throw new WalletProblem(body?.error ?? `Could not read jobs (${res.status}).`);
      setJobs(body.jobs as JobView[]);
      setJobsError(null);
    } catch (error) {
      if (!quiet) setJobsError(error instanceof WalletProblem ? error.message : "Could not load the job history just now. This page tries again on its own.");
    }
  }, []);

  useEffect(() => {
    if (!vaultAddress) return;
    setVault(null);
    setJobs(null);
    void loadVault(vaultAddress);
    const t = setInterval(() => void loadVault(vaultAddress, true), 30_000);
    return () => clearInterval(t);
  }, [vaultAddress, loadVault]);

  // Find the connected wallet's vaults and its USDG balance.
  useEffect(() => {
    if (!account) {
      setOwnedVaults(null);
      setWalletUsdg(null);
      return;
    }
    let cancelled = false;
    setVaultsFailed(false);
    (async () => {
      try {
        const { public: pub } = clients(account);
        const usdg = USDG_ADDRESS[CHAIN.id];
        if (usdg) {
          const bal = await pub.readContract({ address: usdg, abi: ERC20, functionName: "balanceOf", args: [account] });
          if (!cancelled) setWalletUsdg(formatUnits(bal, 6));
        }
        if (factory) {
          const list = await pub.readContract({ address: factory, abi: meterraFactoryAbi, functionName: "vaultsOf", args: [account] });
          if (cancelled) return;
          setOwnedVaults([...list]);
          if (list.length > 0 && !store.get("meterra.vault")) selectVault(list[list.length - 1]!);
        } else if (!cancelled) {
          setOwnedVaults([]);
        }
      } catch (error) {
        if (!cancelled) {
          setVaultsFailed(true);
          setConnectError(explainError(error));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, factory, vaultsRetry]);

  function selectVault(address: Address | null) {
    setVaultAddress(address);
    store.set("meterra.vault", address);
    setTab("overview");
    setApprovals([]);
    setLinkedAgent(null);
    clearLinkParams();
  }

  function clearLinkParams() {
    if (typeof window === "undefined" || !window.location.search) return;
    window.history.replaceState(null, "", window.location.pathname + window.location.hash);
  }

  /** Offers the wallets on this device and WalletConnect; with just one browser wallet and no WalletConnect, uses it directly. */
  async function connect() {
    setConnectError(null);
    const wallets = await findBrowserWallets();
    if (!walletConnectEnabled && wallets.length <= 1) {
      if (wallets[0]) chooseBrowserWallet(wallets[0]);
      return finishConnect();
    }
    setPicker(wallets);
  }

  async function pickWallet(choice: BrowserWallet | "walletconnect") {
    setPicker(null);
    setConnectError(null);
    if (choice === "walletconnect") {
      setConnecting(true);
      try {
        await connectWalletConnect();
      } catch (error) {
        setConnecting(false);
        const msg = (error as Error)?.message ?? "";
        if (!/reset|closed|rejected/i.test(msg)) setConnectError(explainError(error));
        return;
      }
    } else {
      chooseBrowserWallet(choice);
    }
    return finishConnect();
  }

  async function finishConnect() {
    setConnecting(true);
    try {
      const a = await requestAccount();
      setAccount(getAddress(a));
      setProviderTick((t) => t + 1);
      // Reading needs no particular network; only sending does, and that asks again before each transaction.
      await ensureChain().catch(() => undefined);
    } catch (error) {
      setConnectError(explainError(error));
    } finally {
      setConnecting(false);
    }
  }

  function showToast(t: Toast, ms?: number) {
    clearTimeout(toastTimer.current);
    setToast(t);
    if (ms) toastTimer.current = setTimeout(() => setToast(null), ms);
  }

  const run: Runner = async (label, action) => {
    showToast({ kind: "pending", text: `${label}: confirm in your wallet.` });
    try {
      if (account) await ensureChain();
      const hash = await action();
      if (hash) {
        showToast({ kind: "pending", text: `${label}: waiting for Robinhood Chain to confirm.`, hash });
        const receipt = await clients(account!).public.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success") throw new WalletProblem("The transaction failed on chain. Nothing changed.");
        showToast({ kind: "done", text: `${label}: done.`, hash }, 8000);
      } else {
        showToast({ kind: "done", text: `${label}: done.` }, 6000);
      }
      if (vaultAddress) void loadVault(vaultAddress, true);
      if (account) {
        const usdg = USDG_ADDRESS[CHAIN.id];
        if (usdg) void clients(account).public.readContract({ address: usdg, abi: ERC20, functionName: "balanceOf", args: [account] }).then((b) => setWalletUsdg(formatUnits(b, 6)));
      }
      return true;
    } catch (error) {
      showToast({ kind: "error", text: explainError(error) });
      return false;
    }
  };

  /** Sends owner calls to the vault: one call directly, several as one multicall transaction. */
  const send = async (calls: VaultCall[]): Promise<Hex> => {
    if (!account || !vaultAddress) throw new WalletProblem("Connect the owner wallet first.");
    const { wallet, public: pub } = clients(account);
    const resolved = calls;
    if (resolved.length === 1) {
      const { request } = await pub.simulateContract({
        account,
        address: vaultAddress,
        abi: meterraVaultAbi,
        functionName: resolved[0]!.functionName as never,
        args: resolved[0]!.args as never,
      });
      return wallet.writeContract(request);
    }
    const data = resolved.map((c) => encodeFunctionData({ abi: meterraVaultAbi, functionName: c.functionName as never, args: c.args as never }));
    const { request } = await pub.simulateContract({ account, address: vaultAddress, abi: meterraVaultAbi, functionName: "multicall", args: [data] });
    return wallet.writeContract(request);
  };

  /** A plain USDG transfer to the vault: one confirmation, and the vault counts it like a deposit. */
  const deposit = async (amount: bigint): Promise<Hex> => {
    if (!account || !vaultAddress) throw new WalletProblem("Connect the owner wallet first.");
    const usdg = USDG_ADDRESS[CHAIN.id]!;
    const { wallet, public: pub } = clients(account);
    const { request } = await pub.simulateContract({ account, address: usdg, abi: ERC20, functionName: "transfer", args: [vaultAddress, amount] });
    return wallet.writeContract(request);
  };

  /** The agent's ETH balance, read from the public RPC so it works before any wallet is connected. */
  const agentBalance = useCallback(async (who: Address): Promise<bigint> => {
    if (account) return clients(account).public.getBalance({ address: who });
    const res = await fetch(CHAIN.rpcUrls.default.http[0]!, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [who, "latest"] }),
    });
    const body = (await res.json()) as { result?: string };
    if (!body.result) throw new WalletProblem("Could not read the balance.");
    return BigInt(body.result);
  }, [account]);

  /** Sends the agent a little ETH from the owner's wallet for its network fees. */
  const fundAgent = async (to: Address, wei: bigint): Promise<Hex> => {
    if (!account) throw new WalletProblem("Connect the owner wallet first.");
    const { wallet, public: pub } = clients(account);
    const balance = await pub.getBalance({ address: account });
    if (balance < wei) throw new WalletProblem("Your wallet does not have enough ETH on Robinhood Chain for this. Lower the amount or add ETH first.");
    return wallet.sendTransaction({ to, value: wei });
  };

  const createVault = async (): Promise<Hex> => {
    if (!account || !factory) throw new WalletProblem("Connect a wallet first.");
    const { wallet, public: pub } = clients(account);
    // The vault starts ready: recommended limits, every marketplace and GPU, and the owner's local day.
    const setup = recommendedSetup(dayOffsetFromTimezone(new Date().getTimezoneOffset()));
    const { request } = await pub.simulateContract({ account, address: factory, abi: meterraFactoryAbi, functionName: "createVaultWithSetup", args: [setupArgs(setup)] });
    return wallet.writeContract(request);
  };

  const afterCreate = async () => {
    if (!account || !factory) return;
    const list = await clients(account).public.readContract({ address: factory, abi: meterraFactoryAbi, functionName: "vaultsOf", args: [account] });
    setOwnedVaults([...list]);
    if (list.length) selectVault(list[list.length - 1]!);
  };

  // ------------------------------------------------------------------ render

  const lookupErr = addressError(lookup);

  return (
    <div className="console">
      <header className="console-bar">
        <div className="frame">
          <div className="console-bar-start">
            <Link href="/" className="home-mark" aria-label="Meterra home">
              <img className="logo-full" src="/logo.svg" alt="Meterra" width={154} height={28} />
            </Link>
            <span className="network">
              <span className="swatch" aria-hidden="true" />
              <span className="net-name">{CHAIN.name}</span>
            </span>
          </div>
          {account ? (
            <button
              type="button"
              className="wallet-pill"
              title="Disconnect this wallet from the dashboard"
              aria-label={`Disconnect wallet ${account}`}
              onClick={() => {
                setAccount(null);
                setOwnedVaults(null);
                void forgetWallet();
              }}
            >
              <span className="hexaddr">{shortAddress(account)}</span>
              <span className="dim wide-only" style={{ fontSize: 13 }}>
                Disconnect
              </span>
            </button>
          ) : (
            <button type="button" className="pill pill-mint pill-small" onClick={() => void connect()} disabled={connecting}>
              {connecting ? "Connecting..." : "Connect wallet"}
            </button>
          )}
        </div>
      </header>

      <main id="main" className="frame console-body">
        {!vaultAddress && (
          <div className="welcome">
            {!account ? (
              <>
                <h1>Open your vault</h1>
                <p className="welcome-line">Connect the wallet that owns your vault to fund it, set its limits and add agents.</p>
                <div className="action-line" style={{ marginTop: 24 }}>
                  <button type="button" className="pill pill-mint" onClick={() => void connect()} disabled={connecting}>
                    {connecting ? "Connecting..." : "Connect wallet"}
                  </button>
                  <Link href="/docs#vault" className="pill">
                    How vaults work
                  </Link>
                </div>
              </>
            ) : ownedVaults === null && vaultsFailed ? (
              <>
                <h1>Your vaults did not load</h1>
                <p className="welcome-line">{connectError ?? `Your wallet is connected, but reading your vaults from ${CHAIN.name} failed.`} Nothing was changed.</p>
                <div className="action-line" style={{ marginTop: 24 }}>
                  <button
                    type="button"
                    className="pill pill-mint"
                    onClick={() => {
                      setConnectError(null);
                      setVaultsRetry((n) => n + 1);
                    }}
                  >
                    Try again
                  </button>
                </div>
              </>
            ) : ownedVaults === null ? (
              <div aria-busy="true">
                <div className="shimmer" style={{ height: 44, width: "70%" }} />
                <div className="shimmer" style={{ height: 18, width: "90%", marginTop: 16 }} />
              </div>
            ) : !factory ? (
              <>
                <h1>Vault creation is not open yet</h1>
                <p className="welcome-line">
                  The Meterra contracts are not deployed on {CHAIN.name} yet, so new vaults cannot be created. You can still open
                  any existing vault by its address below.
                </p>
              </>
            ) : ownedVaults.length === 0 ? (
              <>
                <h1>Create your vault</h1>
                <p className="welcome-line">
                  Your vault is a contract on {CHAIN.name} that only this wallet controls. It starts with limits of 4.00 USDG per GPU
                  hour, 50 per job, 100 a day and 3 jobs per agent, with every marketplace and GPU allowed. You can change all of
                  them. Creating it costs a small network fee in ETH.
                </p>
                <div className="action-line" style={{ marginTop: 24 }}>
                  <button
                    type="button"
                    className="pill pill-mint"
                    onClick={async () => {
                      const ok = await run("Create the vault", createVault);
                      if (ok) await afterCreate();
                    }}
                  >
                    Create vault
                  </button>
                </div>
              </>
            ) : (
              <>
                <h1>Your vaults</h1>
                <ul className="roster">
                  {ownedVaults.map((v) => (
                    <li key={v}>
                      <span className="hexaddr">{v}</span>
                      <button type="button" className="pill pill-small" onClick={() => selectVault(v)}>
                        Open
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {connectError && !(account && ownedVaults === null && vaultsFailed) && (
              <p className="entry-error" role="alert" style={{ marginTop: 16, fontSize: 15 }}>
                {connectError}
              </p>
            )}

            <p className="or-line">or view any vault</p>
            <form
              className="entry-form"
              onSubmit={(e) => {
                e.preventDefault();
                setLookupTouched(true);
                if (lookupErr) return;
                selectVault(getAddress(lookup));
                setLookup("");
                setLookupTouched(false);
              }}
            >
              <TextField label="Vault address" value={lookup} onChange={setLookup} placeholder="0x..." error={lookupTouched ? lookupErr : null} hint="Anyone can read a vault; only its owner can change it." />
              <div className="action-line">
                <button type="submit" className="pill pill-small">
                  View vault
                </button>
              </div>
            </form>
          </div>
        )}

        {vaultAddress && (
          <>
            <div>
              <h1>{isOwner ? "Your vault" : "Vault"}</h1>
              <div className="vault-id">
                <span className="hexaddr">{vaultAddress}</span>
                {vault && !isOwner && <span>Owned by {shortAddress(vault.owner)}. {account ? "You are not the owner, so this is read only." : "Connect the owner wallet to make changes."}</span>}
                <button type="button" className="pill pill-quiet pill-small" onClick={() => selectVault(null)}>
                  Switch vault
                </button>
              </div>
            </div>

            {vaultError && (
              <div className="slab" style={{ marginTop: 24 }} role="alert">
                <h2>Could not open this vault</h2>
                <p className="slab-help">{vaultError}</p>
                <div className="action-line" style={{ marginTop: 16 }}>
                  <button type="button" className="pill pill-small" onClick={() => void loadVault(vaultAddress)}>
                    Try again
                  </button>
                  <button type="button" className="pill pill-quiet pill-small" onClick={() => selectVault(null)}>
                    Choose another vault
                  </button>
                </div>
              </div>
            )}

            {!vaultError && !vault && (
              <div className="twin" aria-busy="true">
                <div className="slab">
                  <div className="shimmer" style={{ height: 22, width: "40%" }} />
                  <div className="shimmer" style={{ height: 64, width: "70%", marginTop: 18 }} />
                  <div className="shimmer" style={{ height: 10, marginTop: 28 }} />
                  <div className="shimmer" style={{ height: 10, marginTop: 22 }} />
                </div>
                <div className="slab">
                  <div className="shimmer" style={{ height: 22, width: "30%" }} />
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="shimmer" style={{ height: 18, marginTop: 18 }} />
                  ))}
                </div>
              </div>
            )}

            {vault && approvals.length > 0 && (
              <Approvals
                requests={approvals}
                vault={vault}
                isOwner={isOwner}
                account={account}
                run={run}
                send={send}
                onClose={() => {
                  setApprovals([]);
                  clearLinkParams();
                }}
              />
            )}

            {vault && (
              <>
                <nav className="console-sections" aria-label="Vault sections">
                  {TABS.map((t) => (
                    <button key={t.id} type="button" className="pick" aria-pressed={tab === t.id} onClick={() => setTab(t.id)}>
                      {t.label}
                    </button>
                  ))}
                </nav>
                {tab === "overview" && (
                  <Overview
                    vault={vault}
                    jobs={jobsError ? [] : jobs}
                    isOwner={isOwner}
                    run={run}
                    onTab={setTab}
                    onFreeze={(f) => send([{ functionName: f ? "freeze" : "unfreeze", args: [] }])}
                    deposit={deposit}
                    walletBalance={walletUsdg}
                  />
                )}
                {tab === "activity" && (
                  <Activity jobs={jobs} error={jobsError} isOwner={isOwner} run={run} onClose={(id) => send([{ functionName: "closeJob", args: [BigInt(id), 0, `0x${"00".repeat(32)}`] }])} />
                )}
                {tab === "controls" && <Controls vault={vault} isOwner={isOwner} account={account} run={run} send={send} deposit={deposit} walletBalance={walletUsdg} />}
                {tab === "agents" && (
                  <Agents
                    vault={vault}
                    isOwner={isOwner}
                    run={run}
                    send={send}
                    fundAgent={fundAgent}
                    agentBalance={agentBalance}
                    account={account}
                    linkedAgent={linkedAgent}
                    onLinkedDone={() => {
                      setLinkedAgent(null);
                      clearLinkParams();
                    }}
                  />
                )}
                {tab === "backup" && <Funding vault={vault} isOwner={isOwner} account={account} run={run} send={send} />}
                <nav className="thumb-nav" aria-label="Vault sections">
                  {TABS.map((t) => (
                    <button key={t.id} type="button" aria-current={tab === t.id ? "page" : undefined} onClick={() => setTab(t.id)}>
                      <TabIcon id={t.id} />
                      {t.label}
                    </button>
                  ))}
                </nav>
              </>
            )}
          </>
        )}
      </main>

      {picker && <WalletPicker wallets={picker} walletConnect={walletConnectEnabled} onPick={(c) => void pickWallet(c)} onClose={() => setPicker(null)} />}

      {toast && (
        <div className={toast.kind === "error" ? "tx-toast is-error" : "tx-toast"} role={toast.kind === "error" ? "alert" : "status"} aria-live="polite">
          <span>
            {toast.text}{" "}
            {toast.hash && (
              <a href={txUrl(toast.hash)} target="_blank" rel="noopener">
                View transaction
              </a>
            )}
          </span>
          {toast.kind !== "pending" && (
            <button type="button" aria-label="Dismiss" onClick={() => setToast(null)}>
              ×
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function TabIcon({ id }: { id: Tab }) {
  const common = { width: 20, height: 20, viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, "aria-hidden": true };
  if (id === "overview") return <svg {...common}><path d="M3 15a7 7 0 0 1 14 0" /><path d="M10 15l3.5-4" /></svg>;
  if (id === "activity") return <svg {...common}><path d="M4 5h12M4 10h12M4 15h8" /></svg>;
  if (id === "backup") return <svg {...common}><path d="M10 3l6 2.5v4.2c0 3.6-2.5 6.3-6 7.3-3.5-1-6-3.7-6-7.3V5.5z" /><path d="M10 7v6M7 10h6" /></svg>;
  if (id === "controls") return <svg {...common}><path d="M4 6h7M15 6h1M4 14h1M9 14h7" /><circle cx="13" cy="6" r="2" /><circle cx="7" cy="14" r="2" /></svg>;
  return <svg {...common}><circle cx="10" cy="7" r="3" /><path d="M4 17a6 6 0 0 1 12 0" /></svg>;
}
