"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { erc20Abi, formatUnits, getAddress, parseEventLogs, parseUnits, type Abi, type Address, type Hex } from "viem";
import {
  USDG_ADDRESS,
  defaultMaxLtvBps,
  identityRegistryAbi,
  maxAllowedLtvBps,
  meterraFundingFactoryAbi,
  meterraVaultAbi,
  morphoFundingSourceAbi,
  priorsConsentTypedData,
  priorsFundingSourceAbi,
  priorsPoolAbi,
  priorsStockVaultAbi,
} from "@meterra/core";
import { CHAIN, WalletProblem, addressUrl, clients } from "@/lib/wallet";
import { FUNDING_FACTORY, LENDING, SITE } from "@/lib/site";
import { money, type Runner, type VaultView } from "./types";
import { MoneyField, TextField, amountError } from "./ui";

const MAX_SOURCES = 3;
const DAY = 86_400;
const PRIORS_SITE = "https://priors.trade";

type Write = { address: Address; abi: Abi; functionName: string; args?: readonly unknown[] };

// Amounts from the API are base-unit strings; bigints come back as strings too.
type MorphoDetail = {
  kind: "morpho";
  address: Address;
  active: boolean;
  marketId: Hex;
  collateral: { address: Address; symbol: string; decimals: number; amount: string };
  value: string;
  owed: string;
  ltvBps: number;
  maxLtvBps: number;
  liquidationLtvBps: number;
  cap: string;
  room: string;
};
type PriorsDetail = {
  kind: "priors";
  address: Address;
  active: boolean;
  agentId: string;
  delegated: boolean;
  seatLine: boolean;
  cap: string;
  termSeconds: number;
  repayWindowSeconds: number;
  line: string;
  borrowed: string;
  room: string;
  owedSoon: string;
  loans: { id: string; principal: string; fee: string; dueAt: number }[];
};
type Detail = MorphoDetail | PriorsDetail;

type MarketView = {
  id: Hex;
  listed: boolean;
  params: { loanToken: Address; collateralToken: Address; oracle: Address; irm: Address; lltv: string };
  collateral: { address: Address; symbol: string; decimals: number };
  lltv_bps: number;
  liquidity: string;
  borrow_apy: number;
  price: string | null;
};

type PriorsView = {
  agent: { agentId: string; owner: Address | null; enrolled: boolean; defaulted: boolean; frozen: boolean; line: string; borrowed: string; delegate: Address | null; nonce: string };
  stocks: {
    paused: boolean;
    root: string;
    maxLine: string;
    options: { token: Address; symbol: string; decimals: number; ltvBps: number; price: string | null; capLeft: string; hold: string | null }[];
  };
};

const usdg = (base: string | bigint) => money(formatUnits(BigInt(base), 6));
const pct = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
const tokens = (base: string | bigint, decimals: number) =>
  Number(formatUnits(BigInt(base), decimals)).toLocaleString("en-US", { maximumFractionDigits: 4 });

export function Funding({ vault, isOwner, account, run, send }: { vault: VaultView; isOwner: boolean; account: Address | null; run: Runner; send: (calls: { functionName: string; args: readonly unknown[] }[]) => Promise<Hex> }) {
  const vaultAddress = getAddress(vault.vault);
  const [sources, setSources] = useState<Detail[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/v1/vaults/${vaultAddress}/funding`, { cache: "no-store" });
      const body = await res.json();
      if (!res.ok) throw new WalletProblem(body?.error ?? `Could not read backup funding (${res.status}).`);
      setSources(body.sources as Detail[]);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [vaultAddress]);

  useEffect(() => {
    void load();
  }, [load, vault.read_at]);

  /** Simulates, then sends, one contract call from the connected wallet. */
  const write = async (w: Write): Promise<Hex> => {
    if (!account) throw new WalletProblem("Connect the owner wallet first.");
    const { wallet, public: pub } = clients(account);
    const { request } = await pub.simulateContract({ account, address: w.address, abi: w.abi, functionName: w.functionName, args: w.args ?? [] } as never);
    return wallet.writeContract(request as never);
  };

  const step: Runner = async (label, action) => {
    const ok = await run(label, action);
    await load();
    return ok;
  };

  const active = (sources ?? []).filter((s) => s.active).map((s) => s.address);
  const setActive = (list: Address[]) => send([{ functionName: "setFundingSources", args: [list] }]);
  const canAdd = isOwner && !!account && !!FUNDING_FACTORY && active.length < MAX_SOURCES;

  if (!LENDING) {
    return (
      <section className="slab" style={{ marginTop: 24 }}>
        <h2>Backup funding</h2>
        <p className="slab-help">Backup funding is not available on {CHAIN.name}.</p>
      </section>
    );
  }

  return (
    <div className="pile" style={{ marginTop: 24 }}>
      <section className="slab" aria-labelledby="funding-h">
        <div className="slab-head">
          <h2 id="funding-h">Backup funding</h2>
          {vault.backup_funding && <span className="dim tnum">{usdg(parseUnits(vault.backup_funding.room_usdg, 6))} USDG ready</span>}
        </div>
        <p className="slab-help">
          When a job needs more than the vault holds, the vault borrows the difference from these sources at that moment, and pays it back from
          refunds and deposits. Your limits still apply to every job. Nothing is borrowed while the vault can pay by itself.
        </p>

        {error && (
          <p className="entry-error" role="alert" style={{ marginTop: 14 }}>
            {error}
          </p>
        )}
        {!sources && !error && <div className="shimmer" style={{ height: 56, marginTop: 16 }} aria-busy="true" />}
        {sources && sources.length === 0 && (
          <p className="nothing-yet">
            <strong>No backup funding yet.</strong>
            {isOwner
              ? FUNDING_FACTORY
                ? "Borrow against tokens you hold on Morpho, or use a Priors credit line."
                : "Backup funding opens once its contracts are deployed on this network."
              : "The owner can add it here."}
          </p>
        )}
        {sources && sources.length > 0 && (
          <ul className="roster">
            {sources.map((s) => (
              <SourceRow
                key={s.address}
                source={s}
                vault={vaultAddress}
                isOwner={isOwner}
                account={account}
                run={step}
                write={write}
                canTurnOn={active.length < MAX_SOURCES}
                onToggle={() => step(s.active ? "Turn off backup funding" : "Turn on backup funding", () => setActive(s.active ? active.filter((a) => a !== s.address) : [...active, s.address]))}
              />
            ))}
          </ul>
        )}
        {canAdd && !adding && (
          <div className="action-line" style={{ marginTop: 18 }}>
            <button type="button" className="pill pill-mint pill-small" onClick={() => setAdding(true)}>
              Add backup funding
            </button>
          </div>
        )}
      </section>

      {canAdd && adding && account && (
        <AddFunding
          vault={vault}
          account={account}
          run={step}
          write={write}
          turnOn={(source) => setActive([...active, source])}
          onDone={() => {
            setAdding(false);
            void load();
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------
// One source

function SourceRow({
  source,
  vault,
  isOwner,
  account,
  run,
  write,
  canTurnOn,
  onToggle,
}: {
  source: Detail;
  vault: Address;
  isOwner: boolean;
  account: Address | null;
  run: Runner;
  write: (w: Write) => Promise<Hex>;
  canTurnOn: boolean;
  onToggle: () => void;
}) {
  const [open, setOpen] = useState(false);
  const owesNow = source.kind === "morpho" ? BigInt(source.owed) : BigInt(source.owedSoon);
  return (
    <li style={{ display: "block" }}>
      <div className="slab-head">
        <div style={{ minWidth: 0 }}>
          <strong>{source.kind === "morpho" ? `Borrowing against ${source.collateral.symbol} on Morpho` : `Priors credit line, agent ${source.agentId}`}</strong>
          <div className="roster-meta">
            {!source.active ? "Turned off. " : ""}
            {source.kind === "priors" && !source.delegated ? "Waiting for permission to borrow. " : ""}
            Can lend {usdg(source.room)} USDG now
            {owesNow > 0n ? `, ${usdg(owesNow)} USDG to pay back` : ""}
          </div>
        </div>
        <button type="button" className="pill pill-quiet pill-small" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Close" : "Details"}
        </button>
      </div>
      {open && (
        <div style={{ marginTop: 12 }}>
          {source.kind === "morpho" ? (
            <MorphoDetails source={source} isOwner={isOwner} account={account} run={run} write={write} />
          ) : (
            <PriorsDetails source={source} account={account} run={run} write={write} />
          )}
          <div className="action-line" style={{ marginTop: 14 }}>
            {owesNow > 0n && (
              <button type="button" className="pill pill-small" onClick={() => void run("Pay back backup funding", () => write({ address: vault, abi: meterraVaultAbi as Abi, functionName: "settleFunding" }))}>
                Pay back now
              </button>
            )}
            {isOwner && (source.active || canTurnOn) && (
              <button type="button" className="pill pill-quiet pill-small" onClick={onToggle}>
                {source.active ? "Turn off" : "Turn on"}
              </button>
            )}
            <a className="go-link" href={addressUrl(source.address)} target="_blank" rel="noopener">
              View contract
            </a>
          </div>
        </div>
      )}
    </li>
  );
}

function MorphoDetails({ source, isOwner, account, run, write }: { source: MorphoDetail; isOwner: boolean; account: Address | null; run: Runner; write: (w: Write) => Promise<Hex> }) {
  const [amount, setAmount] = useState("");
  const [touched, setTouched] = useState(false);
  const c = source.collateral;
  const err = amountError(amount);
  const sourceAbi = morphoFundingSourceAbi as Abi;

  return (
    <>
      <p className="dim" style={{ fontSize: 15 }}>
        {tokens(c.amount, c.decimals)} {c.symbol} held as collateral, worth {usdg(source.value)} USDG. It borrows until the loan is {pct(source.maxLtvBps)} of that
        value, at most {usdg(source.cap)} USDG. Morpho liquidates collateral at {pct(source.liquidationLtvBps)}; the loan is at {pct(Math.min(source.ltvBps, 100_000))} now.
      </p>
      {isOwner && account && (
        <form className="step-form" onSubmit={(e) => e.preventDefault()} style={{ marginTop: 12 }}>
          <MoneyField label={`${c.symbol} amount`} unit={c.symbol} value={amount} onChange={setAmount} error={touched ? err : null} hint="Adding collateral lets it lend more; taking it out lowers that" />
          <div className="action-line">
            <button
              type="button"
              className="pill pill-small"
              onClick={async () => {
                setTouched(true);
                if (err) return;
                const value = parseUnits(amount.trim(), c.decimals);
                const ok = await approveIfNeeded(account, c.address, source.address, value, c.symbol, run, write);
                if (ok && (await run(`Add ${c.symbol}`, () => write({ address: source.address, abi: sourceAbi, functionName: "addCollateral", args: [value] })))) setAmount("");
              }}
            >
              Add
            </button>
            <button
              type="button"
              className="pill pill-quiet pill-small"
              onClick={async () => {
                setTouched(true);
                if (err) return;
                const value = parseUnits(amount.trim(), c.decimals);
                if (await run(`Take back ${c.symbol}`, () => write({ address: source.address, abi: sourceAbi, functionName: "withdrawCollateral", args: [value, account] }))) setAmount("");
              }}
            >
              Take back
            </button>
          </div>
        </form>
      )}
    </>
  );
}

function PriorsDetails({ source, account, run, write }: { source: PriorsDetail; account: Address | null; run: Runner; write: (w: Write) => Promise<Hex> }) {
  const free = BigInt(source.line) > BigInt(source.borrowed) ? BigInt(source.line) - BigInt(source.borrowed) : 0n;
  return (
    <>
      <p className="dim" style={{ fontSize: 15 }}>
        The agent&apos;s line is {usdg(source.line)} USDG, with {usdg(free)} unused. This source borrows at most {usdg(source.cap)} USDG, for{" "}
        {Math.round(source.termSeconds / DAY)} days a loan, and starts holding vault money back {Math.round(source.repayWindowSeconds / 3600)} hours before a loan is due so it is
        repaid on time.
      </p>
      {source.loans.length > 0 && (
        <ul className="roster" style={{ marginTop: 10 }}>
          {source.loans.map((l) => (
            <li key={l.id}>
              <span className="tnum">
                {usdg(BigInt(l.principal) + BigInt(l.fee))} USDG due {new Date(l.dueAt * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
              </span>
              <span className="roster-meta">loan {l.id}</span>
            </li>
          ))}
        </ul>
      )}
      {!source.delegated && (
        <div className="nothing-yet" role="note">
          <strong>It needs your permission to borrow.</strong>
          The identity&apos;s owner names this source as the agent&apos;s delegate on Priors. That lets it borrow only into this vault.
          {account && LENDING && (
            <div className="action-line" style={{ marginTop: 12 }}>
              <button
                type="button"
                className="pill pill-mint pill-small"
                onClick={() =>
                  void run("Let the source borrow", () =>
                    write({ address: LENDING!.priorsPool, abi: priorsPoolAbi as Abi, functionName: "setDelegate", args: [BigInt(source.agentId), source.address] }),
                  )
                }
              >
                Give permission
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

async function approveIfNeeded(account: Address, token: Address, spender: Address, amount: bigint, symbol: string, run: Runner, write: (w: Write) => Promise<Hex>): Promise<boolean> {
  const allowance = await clients(account).public.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [account, spender] });
  if (allowance >= amount) return true;
  return run(`Allow ${symbol}`, () => write({ address: token, abi: erc20Abi as Abi, functionName: "approve", args: [spender, amount] }));
}

// ---------------------------------------------------------------------------------------------------
// Adding a source

type Kind = "morpho" | "priors";

function AddFunding({
  vault,
  account,
  run,
  write,
  turnOn,
  onDone,
}: {
  vault: VaultView;
  account: Address;
  run: Runner;
  write: (w: Write) => Promise<Hex>;
  turnOn: (source: Address) => Promise<Hex>;
  onDone: () => void;
}) {
  const [kind, setKind] = useState<Kind>("morpho");
  const kinds: { id: Kind; label: string }[] = [
    { id: "morpho", label: "Borrow against tokens" },
    { id: "priors", label: "Priors credit line" },
  ];
  return (
    <section className="slab" aria-labelledby="add-funding-h">
      <div className="slab-head">
        <h2 id="add-funding-h">Add backup funding</h2>
        <button type="button" className="pill pill-quiet pill-small" onClick={onDone}>
          Cancel
        </button>
      </div>
      <div className="switch" role="tablist" aria-label="Kind of backup funding">
        {kinds.map((k) => (
          <button key={k.id} type="button" role="tab" className="switch-option" aria-selected={kind === k.id} onClick={() => setKind(k.id)}>
            {k.label}
          </button>
        ))}
      </div>
      <div className="switch-panel">
        {kind === "morpho" ? (
          <MorphoAdd vault={vault} account={account} run={run} write={write} turnOn={turnOn} onDone={onDone} />
        ) : (
          <PriorsAdd vault={vault} account={account} run={run} write={write} turnOn={turnOn} onDone={onDone} />
        )}
      </div>
    </section>
  );
}

/** The newest source the funding factory made for this vault. */
async function newestSource(account: Address, vault: Address): Promise<Address> {
  const list = await clients(account).public.readContract({ address: FUNDING_FACTORY!, abi: meterraFundingFactoryAbi, functionName: "sourcesOf", args: [vault] });
  const last = list[list.length - 1];
  if (!last) throw new WalletProblem("The new source could not be found. Reload the page and check Backup funding.");
  return getAddress(last);
}

function MorphoAdd({ vault, account, run, write, turnOn, onDone }: { vault: VaultView; account: Address; run: Runner; write: (w: Write) => Promise<Hex>; turnOn: (s: Address) => Promise<Hex>; onDone: () => void }) {
  const vaultAddress = getAddress(vault.vault);
  const [markets, setMarkets] = useState<MarketView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string>("");
  const [other, setOther] = useState(false);
  const [otherId, setOtherId] = useState("");
  const [otherMarket, setOtherMarket] = useState<MarketView | null>(null);
  const [otherError, setOtherError] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [cap, setCap] = useState(vault.policy.max_per_job_usdg);
  const [ltvPct, setLtvPct] = useState("");
  const [balance, setBalance] = useState<bigint | null>(null);
  const [touched, setTouched] = useState(false);
  const [progress, setProgress] = useState<"idle" | "busy">("idle");

  useEffect(() => {
    fetch("/api/v1/lending/markets")
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new WalletProblem(body?.error ?? "Could not load Morpho markets.");
        const list = body.markets as MarketView[];
        setMarkets(list);
        if (list[0]) setSelected(list[0].id);
      })
      .catch((e) => setLoadError((e as Error).message));
  }, []);

  useEffect(() => {
    if (!other || !/^0x[0-9a-fA-F]{64}$/.test(otherId)) {
      setOtherMarket(null);
      setOtherError(null);
      return;
    }
    fetch(`/api/v1/lending/markets/${otherId}`)
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new WalletProblem(body?.error ?? "Could not read that market.");
        if ((body as MarketView).params.loanToken.toLowerCase() !== USDG_ADDRESS[CHAIN.id]?.toLowerCase()) throw new WalletProblem("That market does not lend USDG.");
        setOtherMarket(body as MarketView);
        setOtherError(null);
      })
      .catch((e) => {
        setOtherMarket(null);
        setOtherError((e as Error).message);
      });
  }, [other, otherId]);

  const market = other ? otherMarket : (markets?.find((m) => m.id === selected) ?? null);

  useEffect(() => {
    setBalance(null);
    if (!market) return;
    setLtvPct(String(defaultMaxLtvBps(market.lltv_bps) / 100));
    void clients(account)
      .public.readContract({ address: market.collateral.address, abi: erc20Abi, functionName: "balanceOf", args: [account] })
      .then(setBalance)
      .catch(() => setBalance(null));
  }, [market, account]);

  const limitBps = market ? maxAllowedLtvBps(market.lltv_bps) : 0;
  const ltvBps = Math.round(Number(ltvPct) * 100);
  const errors = {
    amount: market
      ? amountError(amount, { max: balance !== null ? Number(formatUnits(balance, market.collateral.decimals)) : undefined }) ??
        ((amount.trim().split(".")[1]?.length ?? 0) > market.collateral.decimals ? `Use at most ${market.collateral.decimals} decimals.` : null)
      : null,
    cap: amountError(cap),
    ltv: !/^\d+(\.\d)?$/.test(ltvPct.trim()) || ltvBps <= 0 ? "Enter a percentage such as 50." : ltvBps > limitBps ? `At most ${pct(limitBps)} for this market.` : null,
  };
  const valid = !!market && !errors.amount && !errors.cap && !errors.ltv;
  const estimate =
    market?.price && !errors.amount && amount
      ? (parseUnits(amount.trim(), market.collateral.decimals) * BigInt(market.price) * BigInt(ltvBps)) / 10n ** BigInt(market.collateral.decimals) / 10_000n
      : null;

  const submit = async () => {
    setTouched(true);
    if (!valid || !market) return;
    setProgress("busy");
    try {
      const value = parseUnits(amount.trim(), market.collateral.decimals);
      if (!(await approveIfNeeded(account, market.collateral.address, FUNDING_FACTORY!, value, market.collateral.symbol, run, write))) return;
      const params = { ...market.params, lltv: BigInt(market.params.lltv) };
      const made = await run("Create the Morpho source", () =>
        write({ address: FUNDING_FACTORY!, abi: meterraFundingFactoryAbi as Abi, functionName: "createMorphoSource", args: [vaultAddress, params, parseUnits(cap.trim(), 6), ltvBps, value] }),
      );
      if (!made) return;
      const source = await newestSource(account, vaultAddress);
      if (await run("Turn on backup funding", () => turnOn(source))) onDone();
    } finally {
      setProgress("idle");
    }
  };

  if (loadError) return <p className="entry-error">{loadError}</p>;
  if (!markets) return <div className="shimmer" style={{ height: 120 }} aria-busy="true" />;

  return (
    <form
      className="entry-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p className="slab-help" style={{ marginTop: 0 }}>
        Your tokens go into a contract made for this vault, which holds its own position on Morpho. It borrows USDG against them only when a job needs it,
        and only into the vault. You can take the tokens back whenever nothing is owed.
      </p>
      {!other ? (
        <div className="entry">
          <label htmlFor="morpho-market">Token to borrow against</label>
          <select id="morpho-market" className="entry-box" value={selected} onChange={(e) => setSelected(e.target.value)}>
            {markets.map((m) => (
              <option key={m.id} value={m.id}>
                {m.collateral.symbol}, {(m.borrow_apy * 100).toFixed(1)}% a year, liquidation at {pct(m.lltv_bps)}, {usdg(m.liquidity)} USDG available
              </option>
            ))}
          </select>
          <span className="entry-hint">
            Markets Morpho lists on {CHAIN.name}.{" "}
            <button type="button" className="go-link" style={{ background: "none", border: 0, padding: 0, cursor: "pointer" }} onClick={() => setOther(true)}>
              Use another market
            </button>
          </span>
        </div>
      ) : (
        <>
          <TextField label="Morpho market id" value={otherId} onChange={setOtherId} placeholder="0x..." error={otherError} hint="From the market's page on Morpho or Longbow" />
          {otherMarket && !otherMarket.listed && (
            <p className="nothing-yet" role="note" style={{ marginTop: 0 }}>
              <strong>Morpho has not reviewed this market.</strong>
              Check its price source and liquidation point before you deposit. A bad price source can liquidate your tokens.
            </p>
          )}
          {otherMarket && (
            <p className="dim" style={{ fontSize: 15 }}>
              {otherMarket.collateral.symbol}, {(otherMarket.borrow_apy * 100).toFixed(1)}% a year, liquidation at {pct(otherMarket.lltv_bps)}, {usdg(otherMarket.liquidity)} USDG
              available.
            </p>
          )}
          <div>
            <button type="button" className="pill pill-quiet pill-small" onClick={() => setOther(false)}>
              Back to the listed markets
            </button>
          </div>
        </>
      )}
      {market && (
        <>
          <div className="entry-pair">
            <MoneyField
              label={`${market.collateral.symbol} to deposit`}
              unit={market.collateral.symbol}
              value={amount}
              onChange={setAmount}
              error={touched ? errors.amount : null}
              hint={balance === null ? "Reading your wallet" : `${tokens(balance, market.collateral.decimals)} ${market.collateral.symbol} in your wallet`}
            />
            <MoneyField label="Most it may borrow" value={cap} onChange={setCap} error={touched ? errors.cap : null} hint="In total, at any one time" />
            <MoneyField
              label="Borrow up to"
              unit="%"
              value={ltvPct}
              onChange={setLtvPct}
              error={touched ? errors.ltv : null}
              hint={`Of the collateral's value. Morpho liquidates at ${pct(market.lltv_bps)}.`}
            />
          </div>
          {estimate !== null && (
            <p className="dim tnum" style={{ fontSize: 15 }}>
              About {usdg(estimate < parseUnits(cap.trim() || "0", 6) ? estimate : parseUnits(cap.trim() || "0", 6))} USDG of backup at today&apos;s price. Interest is
              charged only while a loan is open.
            </p>
          )}
          <div className="action-line">
            <button type="submit" className="pill pill-mint pill-small" disabled={progress === "busy"}>
              {progress === "busy" ? "Working..." : "Set up"}
            </button>
            <span className="dim" style={{ fontSize: 14 }}>
              Up to three confirmations: allow the token, create the source, turn it on.
            </span>
          </div>
        </>
      )}
    </form>
  );
}

// ---------------------------------------------------------------------------------------------------
// Priors

/** The connected wallet's ERC-8004 identities, from the explorer. Empty when it cannot tell. */
async function ownedIdentities(owner: Address): Promise<string[]> {
  if (!LENDING) return [];
  try {
    const res = await fetch(`${CHAIN.blockExplorers!.default.url}/api/v2/addresses/${owner}/nft?type=ERC-721`);
    if (!res.ok) return [];
    const body = (await res.json()) as { items?: { id: string; token?: { address_hash?: string; address?: string } }[] };
    return (body.items ?? [])
      .filter((i) => (i.token?.address_hash ?? i.token?.address ?? "").toLowerCase() === LENDING!.identityRegistry.toLowerCase())
      .map((i) => i.id);
  } catch {
    return [];
  }
}

function PriorsAdd({ vault, account, run, write, turnOn, onDone }: { vault: VaultView; account: Address; run: Runner; write: (w: Write) => Promise<Hex>; turnOn: (s: Address) => Promise<Hex>; onDone: () => void }) {
  const vaultAddress = getAddress(vault.vault);
  const [owned, setOwned] = useState<string[] | null>(null);
  const [agentId, setAgentId] = useState("");
  const [view, setView] = useState<PriorsView | null>(null);
  const [viewError, setViewError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    void ownedIdentities(account).then((ids) => {
      setOwned(ids);
      if (ids.length) setAgentId((current) => current || ids[ids.length - 1]!);
    });
  }, [account]);

  useEffect(() => {
    setView(null);
    setViewError(null);
    if (!/^\d+$/.test(agentId)) return;
    fetch(`/api/v1/lending/priors/${agentId}`)
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new WalletProblem(body?.error ?? "Could not read Priors.");
        setView(body as PriorsView);
      })
      .catch((e) => setViewError((e as Error).message));
  }, [agentId, reload]);

  const ownsIt = !!view?.agent.owner && view.agent.owner.toLowerCase() === account.toLowerCase();
  const free = view ? BigInt(view.agent.line) - BigInt(view.agent.borrowed) : 0n;
  const hasLine = !!view && free > 0n;

  const register = async () => {
    let id: string | null = null;
    const ok = await run("Create an agent identity", async () => {
      const hash = await write({ address: LENDING!.identityRegistry, abi: identityRegistryAbi as Abi, functionName: "register", args: [`${SITE.url}/app?vault=${vaultAddress}`] });
      const receipt = await clients(account).public.waitForTransactionReceipt({ hash });
      const minted = parseEventLogs({ abi: identityRegistryAbi, logs: receipt.logs, eventName: "Transfer" }).find((l) => l.args.to.toLowerCase() === account.toLowerCase());
      if (minted) id = minted.args.tokenId.toString();
      return hash;
    });
    if (ok && id) {
      setOwned((o) => [...(o ?? []), id!]);
      setAgentId(id);
    }
  };

  const identityState = !view ? "now" : ownsIt ? "done" : "now";
  const lineState = !view || !ownsIt ? "later" : hasLine ? "done" : "now";

  return (
    <div>
      <p className="slab-help" style={{ marginTop: 0 }}>
        Priors lends against an agent identity&apos;s credit line. A contract made for this vault borrows on that line only when a job needs it, sends the money
        straight to the vault, and repays each loan before it is due. Loans run at least a week, with a fixed fee.
      </p>
      <ol className="first-steps">
        <li data-state={identityState}>
          <div className="step-head">
            <strong>Agent identity</strong>
            {ownsIt && <span className="step-done">Agent {agentId}</span>}
          </div>
          {owned === null ? (
            <div className="shimmer" style={{ height: 40, marginTop: 8 }} />
          ) : (
            <div className="step-form" style={{ display: "block" }}>
              {owned.length > 1 && (
                <div className="flip-picks" role="group" aria-label="Your identities">
                  {owned.map((id) => (
                    <button key={id} type="button" className="flip-pick" aria-pressed={agentId === id} onClick={() => setAgentId(id)}>
                      Agent {id}
                    </button>
                  ))}
                </div>
              )}
              {owned.length === 0 && <p>Priors gives credit lines to ERC-8004 agent identities. This wallet has none yet, so create one, or enter an id you own.</p>}
              <div className="entry-pair" style={{ marginTop: 12, alignItems: "end" }}>
                <TextField label="Identity id" value={agentId} onChange={(v) => setAgentId(v.replace(/[^\d]/g, ""))} placeholder="437" error={viewError} />
                <div className="action-line" style={{ marginTop: 0 }}>
                  <button type="button" className={owned.length ? "pill pill-quiet pill-small" : "pill pill-mint pill-small"} onClick={() => void register()}>
                    Create a new identity
                  </button>
                </div>
              </div>
              {view && !view.agent.owner && <p className="entry-error">There is no identity with that id.</p>}
              {view && view.agent.owner && !ownsIt && (
                <p className="entry-error">Agent {agentId} belongs to another wallet. Connect the wallet that owns it, or use one of yours.</p>
              )}
              {view && ownsIt && (view.agent.defaulted || view.agent.frozen) && <p className="entry-error">Priors has stopped lending to this identity.</p>}
            </div>
          )}
        </li>

        <li data-state={lineState}>
          <div className="step-head">
            <strong>Credit line</strong>
            {lineState === "done" && <span className="step-done">{usdg(free)} USDG unused</span>}
          </div>
          {lineState === "now" && view && <StockLine view={view} agentId={BigInt(agentId)} account={account} run={run} write={write} onOpened={() => setReload((r) => r + 1)} />}
        </li>

        <li data-state={lineState === "done" ? "now" : "later"}>
          <div className="step-head">
            <strong>Connect it to the vault</strong>
          </div>
          {lineState === "done" && view && (
            <PriorsSourceForm vault={vault} account={account} agentId={BigInt(agentId)} free={free} run={run} write={write} turnOn={turnOn} onDone={onDone} />
          )}
        </li>
      </ol>
    </div>
  );
}

function StockLine({ view, agentId, account, run, write, onOpened }: { view: PriorsView; agentId: bigint; account: Address; run: Runner; write: (w: Write) => Promise<Hex>; onOpened: () => void }) {
  const options = view.stocks.options;
  const [token, setToken] = useState<Address | "">(options.find((o) => !o.hold && o.price)?.token ?? options[0]?.token ?? "");
  const [amount, setAmount] = useState("");
  const [touched, setTouched] = useState(false);
  const [balance, setBalance] = useState<bigint | null>(null);
  const option = options.find((o) => o.token === token) ?? null;

  useEffect(() => {
    setBalance(null);
    if (!option) return;
    void clients(account).public.readContract({ address: option.token, abi: erc20Abi, functionName: "balanceOf", args: [account] }).then(setBalance).catch(() => setBalance(null));
  }, [option, account]);

  const err = option ? amountError(amount, { max: balance !== null ? Number(formatUnits(balance, option.decimals)) : undefined }) : "Pick a token.";
  const line = useMemo(() => {
    if (!option?.price || err) return null;
    const value = (parseUnits(amount.trim(), option.decimals) * BigInt(option.price)) / 10n ** BigInt(option.decimals);
    const l = (value * BigInt(option.ltvBps)) / 10_000n;
    const max = BigInt(view.stocks.maxLine);
    return l > max ? max : l;
  }, [option, amount, err, view.stocks.maxLine]);

  const open = async () => {
    setTouched(true);
    if (err || !option || !LENDING) return;
    const value = parseUnits(amount.trim(), option.decimals);
    if (!(await approveIfNeeded(account, option.token, LENDING.priorsStockVault, value, option.symbol, run, write))) return;
    const ok = await run("Open the Priors line", async () => {
      const consent = {
        agentId,
        sponsorId: BigInt(view.stocks.root),
        owner: account,
        maxPremiumBps: 0n,
        nonce: BigInt(view.agent.nonce),
        deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
      };
      const sig = await clients(account).wallet.signTypedData({ account, ...priorsConsentTypedData(CHAIN.id, consent) });
      return write({ address: LENDING!.priorsStockVault, abi: priorsStockVaultAbi as Abi, functionName: "open", args: [agentId, option.token, value, consent, sig] });
    });
    if (ok) onOpened();
  };

  if (view.stocks.paused || options.length === 0) {
    return (
      <p>
        Priors is not opening stock lines right now. You can get a line another way on{" "}
        <a href={PRIORS_SITE} target="_blank" rel="noopener">
          priors.trade
        </a>
        , then come back.
      </p>
    );
  }

  return (
    <>
      <p>
        Deposit stock tokens with Priors to open a line for this identity. You get them back when the line closes. Or get a line another way (an invite, your
        $PRIORS, Ethos) on{" "}
        <a href={PRIORS_SITE} target="_blank" rel="noopener">
          priors.trade
        </a>
        .
      </p>
      <form
        className="entry-form"
        style={{ marginTop: 12 }}
        onSubmit={(e) => {
          e.preventDefault();
          void open();
        }}
      >
        <div className="entry-pair">
          <div className="entry">
            <label htmlFor="priors-token">Token</label>
            <select id="priors-token" className="entry-box" value={token} onChange={(e) => setToken(e.target.value as Address)}>
              {options.map((o) => (
                <option key={o.token} value={o.token} disabled={!!o.hold || !o.price || BigInt(o.capLeft) === 0n}>
                  {o.symbol}, line of {pct(o.ltvBps)} of its value{o.hold ? " (paused)" : BigInt(o.capLeft) === 0n ? " (full)" : ""}
                </option>
              ))}
            </select>
            {option?.hold && <span className="entry-error">New lines on {option.symbol} wait: {option.hold}.</span>}
          </div>
          {option && (
            <MoneyField
              label={`${option.symbol} to deposit`}
              unit={option.symbol}
              value={amount}
              onChange={setAmount}
              error={touched ? err : null}
              hint={balance === null ? "Reading your wallet" : `${tokens(balance, option.decimals)} ${option.symbol} in your wallet`}
            />
          )}
        </div>
        {line !== null && (
          <p className="dim tnum" style={{ fontSize: 15 }}>
            A line of about {usdg(line)} USDG{BigInt(view.stocks.maxLine) === line ? `, the most one line can be` : ""}.
          </p>
        )}
        <div className="action-line">
          <button type="submit" className="pill pill-mint pill-small" disabled={!option || !!option.hold}>
            Open line
          </button>
          <span className="dim" style={{ fontSize: 14 }}>
            Allow the token, sign Priors&apos; consent, then open.
          </span>
        </div>
      </form>
    </>
  );
}

function PriorsSourceForm({
  vault,
  account,
  agentId,
  free,
  run,
  write,
  turnOn,
  onDone,
}: {
  vault: VaultView;
  account: Address;
  agentId: bigint;
  free: bigint;
  run: Runner;
  write: (w: Write) => Promise<Hex>;
  turnOn: (s: Address) => Promise<Hex>;
  onDone: () => void;
}) {
  const vaultAddress = getAddress(vault.vault);
  const perJob = parseUnits(vault.policy.max_per_job_usdg, 6);
  const [cap, setCap] = useState(formatUnits(free < perJob || perJob === 0n ? free : perJob, 6));
  const [days, setDays] = useState("8");
  const [seat, setSeat] = useState(false);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const errors = {
    cap: amountError(cap),
    days: /^\d{1,3}$/.test(days) && Number(days) >= 7 ? null : "At least 7 days: Priors only credits loans held a week.",
  };

  const submit = async () => {
    setTouched(true);
    if (errors.cap || errors.days) return;
    setBusy(true);
    try {
      const made = await run("Create the Priors source", () =>
        write({
          address: FUNDING_FACTORY!,
          abi: meterraFundingFactoryAbi as Abi,
          functionName: "createPriorsSource",
          args: [vaultAddress, agentId, seat, parseUnits(cap.trim(), 6), BigInt(Number(days) * DAY), BigInt(DAY)],
        }),
      );
      if (!made) return;
      const source = await newestSource(account, vaultAddress);
      if (!(await run("Let the source borrow", () => write({ address: LENDING!.priorsPool, abi: priorsPoolAbi as Abi, functionName: "setDelegate", args: [agentId, source] })))) return;
      if (seat) await run("Tell Priors about the delegate", () => write({ address: source, abi: priorsFundingSourceAbi as Abi, functionName: "prepareSeat" }));
      if (await run("Turn on backup funding", () => turnOn(source))) onDone();
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="entry-form"
      style={{ marginTop: 8 }}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="entry-pair">
        <MoneyField label="Most it may borrow" value={cap} onChange={setCap} error={touched ? errors.cap : null} hint="In total, across open loans" />
        <MoneyField label="Loan length" unit="days" inputMode="numeric" value={days} onChange={setDays} error={touched ? errors.days : null} hint="Each loan is repaid a day before it is due" />
      </div>
      <label className="tickbox">
        <input type="checkbox" checked={seat} onChange={(e) => setSeat(e.target.checked)} />
        <span>This line comes from $PRIORS I hold (a seat). Priors waits 24 hours before a new delegate can borrow on a seat line.</span>
      </label>
      <div className="action-line">
        <button type="submit" className="pill pill-mint pill-small" disabled={busy}>
          {busy ? "Working..." : "Connect"}
        </button>
        <span className="dim" style={{ fontSize: 14 }}>
          Create the source, give it permission to borrow, turn it on.
        </span>
      </div>
    </form>
  );
}
