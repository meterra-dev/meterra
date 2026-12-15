"use client";

import { useEffect, useMemo, useState } from "react";
import { getAddress, parseUnits, type Address } from "viem";
import { gpuCatalog, gpuId, marketplaceId, type MarketplaceSlug } from "@meterra/core";
import { addressUrl } from "@/lib/wallet";
import { MARKET_NAMES, money, type Runner, type VaultView } from "./types";
import { MoneyField, TextField, addressError, amountError } from "./ui";

export type VaultCall = { functionName: string; args: readonly unknown[] };
export type Send = (calls: VaultCall[]) => Promise<`0x${string}`>;

const MARKETS: MarketplaceSlug[] = ["tensorgrid", "latens", "idlex"];
const INDEXED = ["H100", "A100", "H200", "L40S", "RTX 4090"];

type Section = "limits" | "approvals" | "addresses" | "funds";
const SECTIONS: { id: Section; label: string }[] = [
  { id: "limits", label: "Limits" },
  { id: "approvals", label: "Approvals" },
  { id: "addresses", label: "Payment addresses" },
  { id: "funds", label: "Funds" },
];

export function Controls({
  vault,
  isOwner,
  account,
  run,
  send,
  deposit,
  walletBalance,
}: {
  vault: VaultView;
  isOwner: boolean;
  account: Address | null;
  run: Runner;
  send: Send;
  deposit: (amount: bigint) => Promise<`0x${string}`>;
  walletBalance: string | null;
}) {
  const disabled = !isOwner;
  const [section, setSection] = useState<Section>("limits");
  const sections = SECTIONS.filter((x) => x.id !== "funds" || account);
  const shown = sections.some((x) => x.id === section) ? section : "limits";
  const ids = sections.map((x) => x.id);
  const pick = (id: Section, focus = false) => {
    setSection(id);
    if (focus) document.getElementById(`controls-${id}`)?.focus();
  };

  return (
    <div style={{ marginTop: 24 }}>
      {!isOwner && (
        <p className="nothing-yet" role="note" style={{ marginTop: 0, marginBottom: 4 }}>
          <strong>View only.</strong>
          Only the vault&apos;s owner can change these settings. Connect the owner wallet to edit them.
        </p>
      )}
      <div className="switch" role="tablist" aria-label="Vault settings" style={isOwner ? { marginTop: 0 } : undefined}>
        {sections.map((x) => (
          <button
            key={x.id}
            id={`controls-${x.id}`}
            type="button"
            role="tab"
            className="switch-option"
            aria-selected={x.id === shown}
            aria-controls={`controls-${x.id}-panel`}
            tabIndex={x.id === shown ? 0 : -1}
            onClick={() => pick(x.id)}
            onKeyDown={(e) => {
              const i = ids.indexOf(shown);
              const next =
                e.key === "ArrowRight" ? ids[(i + 1) % ids.length] : e.key === "ArrowLeft" ? ids[(i + ids.length - 1) % ids.length] : undefined;
              if (!next) return;
              e.preventDefault();
              pick(next, true);
            }}
          >
            {x.label}
          </button>
        ))}
      </div>
      <div id="controls-limits-panel" role="tabpanel" aria-labelledby="controls-limits" className="switch-panel" hidden={shown !== "limits"}>
        <PolicyPanel vault={vault} disabled={disabled} run={run} send={send} />
      </div>
      <div id="controls-approvals-panel" role="tabpanel" aria-labelledby="controls-approvals" className="switch-panel" hidden={shown !== "approvals"}>
        <ApprovalsPanel vault={vault} disabled={disabled} run={run} send={send} />
      </div>
      <div id="controls-addresses-panel" role="tabpanel" aria-labelledby="controls-addresses" className="switch-panel" hidden={shown !== "addresses"}>
        <DestinationsPanel vault={vault} disabled={disabled} run={run} send={send} />
      </div>
      {account && (
        <div id="controls-funds-panel" role="tabpanel" aria-labelledby="controls-funds" className="switch-panel" hidden={shown !== "funds"}>
          <FundsPanel vault={vault} account={account} disabled={disabled} run={run} send={send} deposit={deposit} walletBalance={walletBalance} />
        </div>
      )}
    </div>
  );
}

/** Whole-hour offsets from UTC, as the vault stores them. */
const ZONES = Array.from({ length: 29 }, (_, i) => i - 14);
const zoneName = (hours: number) => {
  if (hours === 0) return "UTC";
  const h = Math.floor(Math.abs(hours));
  const m = Math.round((Math.abs(hours) - h) * 60);
  return `UTC${hours > 0 ? "+" : "−"}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
};

function PolicyPanel({ vault, disabled, run, send }: { vault: VaultView; disabled: boolean; run: Runner; send: Send }) {
  const initial = useMemo(
    () => ({
      hourly: vault.policy.max_gpu_hourly_usdg,
      perJob: vault.policy.max_per_job_usdg,
      daily: vault.policy.daily_limit_usdg,
      jobs: String(vault.policy.max_jobs_per_agent),
      zone: String(vault.policy.day_offset_hours),
    }),
    [vault.policy],
  );
  const [form, setForm] = useState(initial);
  const [touched, setTouched] = useState(false);
  useEffect(() => setForm(initial), [initial]);

  const errors = {
    hourly: amountError(form.hourly, { allowZero: true }),
    perJob: amountError(form.perJob, { allowZero: true }),
    daily: amountError(form.daily, { allowZero: true }),
    jobs: /^\d{1,4}$/.test(form.jobs.trim()) ? null : "Enter a whole number, such as 3.",
  };
  const valid = Object.values(errors).every((e) => e === null);
  const changed = JSON.stringify(form) !== JSON.stringify(initial);
  const perJobOverDaily = valid && Number(form.perJob) > Number(form.daily) && Number(form.daily) > 0;

  return (
    <section className="slab" aria-labelledby="limits-h">
      <h2 id="limits-h">Spending limits</h2>
      <p className="slab-help">The vault checks every purchase against these. Setting a limit to 0 blocks that kind of spending.</p>
      <form
        className="entry-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setTouched(true);
          if (!valid) return;
          const calls: VaultCall[] = [
            {
              functionName: "setPolicy",
              args: [
                {
                  maxGpuHourlyRate: parseUnits(form.hourly.trim(), 6),
                  maxPerJob: parseUnits(form.perJob.trim(), 6),
                  dailyLimit: parseUnits(form.daily.trim(), 6),
                  maxJobsPerAgent: Number(form.jobs.trim()),
                },
              ],
            },
          ];
          if (form.zone !== initial.zone) calls.push({ functionName: "setDayOffset", args: [Math.round(Number(form.zone) * 3600)] });
          await run("Save limits", () => send(calls));
        }}
      >
        <div className="entry-pair">
          <MoneyField label="Highest price per GPU hour" value={form.hourly} disabled={disabled} onChange={(v) => setForm({ ...form, hourly: v })} error={touched ? errors.hourly : null} hint="A machine with 8 GPUs may cost up to 8 times this" />
          <MoneyField label="Most per job" value={form.perJob} disabled={disabled} onChange={(v) => setForm({ ...form, perJob: v })} error={touched ? errors.perJob : null} hint="The most one rental or job may commit" />
          <MoneyField label="Daily limit" value={form.daily} disabled={disabled} onChange={(v) => setForm({ ...form, daily: v })} error={touched ? errors.daily : null} hint={`Resets at midnight ${zoneName(Number(form.zone))}`} />
          <MoneyField label="Jobs at once, per agent" value={form.jobs} unit="jobs" inputMode="numeric" disabled={disabled} onChange={(v) => setForm({ ...form, jobs: v })} error={touched ? errors.jobs : null} hint="Each agent's own limit" />
          <div className="entry">
            <label htmlFor="day-zone">Your time zone</label>
            <select id="day-zone" className="entry-box" value={form.zone} disabled={disabled} onChange={(e) => setForm({ ...form, zone: e.target.value })}>
              {(ZONES.includes(Number(initial.zone)) ? ZONES : [...ZONES, Number(initial.zone)].sort((a, b) => a - b)).map((h) => (
                <option key={h} value={String(h)}>
                  {zoneName(h)}
                </option>
              ))}
            </select>
            <span className="entry-hint">The daily limit starts over at your midnight</span>
          </div>
        </div>
        {perJobOverDaily && <p className="dim" style={{ fontSize: 14 }}>The per-job limit is above the daily limit, so the daily limit is what applies.</p>}
        <div className="action-line">
          <button type="submit" className="pill pill-mint pill-small" disabled={disabled || !changed}>
            Save limits
          </button>
          {changed && !disabled && (
            <button type="button" className="pill pill-quiet pill-small" onClick={() => setForm(initial)}>
              Undo changes
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

function ApprovalsPanel({ vault, disabled, run, send }: { vault: VaultView; disabled: boolean; run: Runner; send: Send }) {
  const initialMarkets = useMemo(() => new Set(vault.approved_marketplaces), [vault.approved_marketplaces]);
  const initialGpus = useMemo(() => new Set(vault.approved_gpus), [vault.approved_gpus]);
  const [markets, setMarkets] = useState(initialMarkets);
  const [gpus, setGpus] = useState(initialGpus);
  useEffect(() => setMarkets(new Set(initialMarkets)), [initialMarkets]);
  useEffect(() => setGpus(new Set(initialGpus)), [initialGpus]);

  const catalog = useMemo(() => {
    const all = gpuCatalog();
    return [...all.filter((g) => INDEXED.includes(g.key)), ...all.filter((g) => !INDEXED.includes(g.key))];
  }, []);

  const diff = (now: Set<string>, before: Set<string>) => ({
    add: [...now].filter((x) => !before.has(x)),
    remove: [...before].filter((x) => !now.has(x)),
  });
  const m = diff(markets, initialMarkets);
  const g = diff(gpus, initialGpus);
  const changed = m.add.length + m.remove.length + g.add.length + g.remove.length > 0;

  const toggle = (set: Set<string>, key: string, update: (s: Set<string>) => void) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    update(next);
  };

  return (
    <section className="slab" aria-labelledby="approvals-h">
      <h2 id="approvals-h">Marketplaces and GPUs</h2>
      <p className="slab-help">Agents can only buy from approved marketplaces, and only the GPU models you approve here.</p>
      <h3 style={{ marginTop: 18 }}>Marketplaces</h3>
      <div className="flip-picks" role="group" aria-label="Marketplaces">
        {MARKETS.map((k) => (
          <button key={k} type="button" className="flip-pick" aria-pressed={markets.has(k)} disabled={disabled} onClick={() => toggle(markets, k, setMarkets)}>
            {MARKET_NAMES[k]}
          </button>
        ))}
      </div>
      <h3 style={{ marginTop: 22 }}>GPU models</h3>
      <div className="flip-picks" role="group" aria-label="GPU models">
        {catalog.map((gpu) => (
          <button key={gpu.key} type="button" className="flip-pick" aria-pressed={gpus.has(gpu.key)} disabled={disabled} onClick={() => toggle(gpus, gpu.key, setGpus)}>
            {gpu.key === "JOB" ? "Per-job compute" : gpu.key}
          </button>
        ))}
      </div>
      <p className="dim" style={{ fontSize: 14, marginTop: 12 }}>
        Per-job compute lets agents run jobs on marketplaces such as idlex, where the marketplace picks the hardware.
      </p>
      <div className="action-line" style={{ marginTop: 18 }}>
        <button
          type="button"
          className="pill pill-mint pill-small"
          disabled={disabled || !changed}
          onClick={() => {
            const calls: { functionName: string; args: readonly unknown[] }[] = [];
            if (m.add.length) calls.push({ functionName: "setMarketplaces", args: [m.add.map((s) => marketplaceId(s as MarketplaceSlug)), true] });
            if (m.remove.length) calls.push({ functionName: "setMarketplaces", args: [m.remove.map((s) => marketplaceId(s as MarketplaceSlug)), false] });
            if (g.add.length) calls.push({ functionName: "setGpus", args: [g.add.map((k) => gpuId(k)), true] });
            if (g.remove.length) calls.push({ functionName: "setGpus", args: [g.remove.map((k) => gpuId(k)), false] });
            void run("Save approvals", () => send(calls));
          }}
        >
          Save approvals
        </button>
        {changed && !disabled && (
          <button
            type="button"
            className="pill pill-quiet pill-small"
            onClick={() => {
              setMarkets(new Set(initialMarkets));
              setGpus(new Set(initialGpus));
            }}
          >
            Undo changes
          </button>
        )}
      </div>
    </section>
  );
}

function DestinationsPanel({ vault, disabled, run, send }: { vault: VaultView; disabled: boolean; run: Runner; send: Send }) {
  const [address, setAddress] = useState("");
  const [market, setMarket] = useState<MarketplaceSlug>("tensorgrid");
  const [skipWait, setSkipWait] = useState(false);
  const [touched, setTouched] = useState(false);
  const [delay, setDelay] = useState(String(vault.policy.destination_delay_hours));
  useEffect(() => setDelay(String(vault.policy.destination_delay_hours)), [vault.policy.destination_delay_hours]);
  const firstSetup = vault.job_count === 0;
  const err = addressError(address);
  const delayErr = /^\d{1,3}$/.test(delay) && Number(delay) <= 720 ? null : "Enter whole hours from 0 to 720.";
  const hours = vault.policy.destination_delay_hours;

  return (
    <section className="slab" aria-labelledby="dest-h">
      <h2 id="dest-h">Payment addresses</h2>
      <p className="slab-help">
        Agents can only pay these addresses, each for one marketplace. A new address can be paid {hours > 0 ? `${hours} hours` : "immediately"} after you add it.
        Check every address with the marketplace before adding it.
      </p>
      {vault.destinations.length === 0 ? (
        <p className="nothing-yet">
          <strong>No payment addresses yet.</strong>
          The first time your agent uses a marketplace, it sends you a link that adds that marketplace&apos;s address in one step.
        </p>
      ) : (
        <ul className="roster">
          {vault.destinations.map((d) => (
            <li key={d.address}>
              <div style={{ minWidth: 0 }}>
                <a className="hexaddr" href={addressUrl(d.address)} target="_blank" rel="noopener">
                  {d.address}
                </a>
                <div className="roster-meta">
                  {MARKET_NAMES[d.marketplace] ?? "Unknown marketplace"},{" "}
                  {d.active ? "can be paid" : `can be paid from ${new Date(d.active_from).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`}
                </div>
              </div>
              {!disabled && (
                <button type="button" className="pill pill-quiet pill-small" onClick={() => void run("Remove the address", () => send([{ functionName: "removeDestination", args: [d.address as Address] }]))}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!disabled && (
        <form
          className="entry-form"
          onSubmit={async (e) => {
            e.preventDefault();
            setTouched(true);
            if (err) return;
            const dest = getAddress(address);
            const id = marketplaceId(market);
            const calls =
              skipWait && firstSetup && hours > 0
                ? [
                    { functionName: "setDestinationDelay", args: [0n] },
                    { functionName: "proposeDestination", args: [dest, id] },
                    { functionName: "setDestinationDelay", args: [BigInt(hours * 3600)] },
                  ]
                : [{ functionName: "proposeDestination", args: [dest, id] }];
            const ok = await run("Add the payment address", () => send(calls));
            if (ok) {
              setAddress("");
              setTouched(false);
              setSkipWait(false);
            }
          }}
        >
          <div className="entry-pair">
            <TextField label="Address" value={address} onChange={setAddress} placeholder="0x..." error={touched ? err : null} />
            <div className="entry">
              <label htmlFor="dest-market">Marketplace</label>
              <select id="dest-market" className="entry-box" value={market} onChange={(e) => setMarket(e.target.value as MarketplaceSlug)}>
                {MARKETS.map((k) => (
                  <option key={k} value={k}>
                    {MARKET_NAMES[k]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {firstSetup && hours > 0 && (
            <label className="tickbox">
              <input type="checkbox" checked={skipWait} onChange={(e) => setSkipWait(e.target.checked)} />
              <span>Make it payable now. Offered only before the vault&apos;s first job, while you are setting it up.</span>
            </label>
          )}
          <div className="action-line">
            <button type="submit" className="pill pill-mint pill-small">
              Add address
            </button>
          </div>
        </form>
      )}
      {!disabled && (
        <form
          className="entry-form"
          style={{ borderTop: "1px solid var(--raise-2)", paddingTop: 18, marginTop: 22 }}
          onSubmit={async (e) => {
            e.preventDefault();
            if (delayErr) return;
            await run("Change the waiting period", () => send([{ functionName: "setDestinationDelay", args: [BigInt(Number(delay) * 3600)] }]));
          }}
        >
          <div className="entry-pair">
            <MoneyField label="Waiting period for new addresses" unit="hours" inputMode="numeric" value={delay} onChange={setDelay} error={delayErr} hint="Optional. 0 means new addresses can be paid at once. Applies to addresses added after you change it." />
          </div>
          <div className="action-line">
            <button type="submit" className="pill pill-quiet pill-small" disabled={!!delayErr || Number(delay) === hours}>
              Save waiting period
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

function FundsPanel({
  vault,
  account,
  disabled,
  run,
  send,
  deposit,
  walletBalance,
}: {
  vault: VaultView;
  account: Address;
  disabled: boolean;
  run: Runner;
  send: Send;
  deposit: (amount: bigint) => Promise<`0x${string}`>;
  walletBalance: string | null;
}) {
  const [inAmount, setIn] = useState("");
  const [outAmount, setOut] = useState("");
  const [touchedIn, setTouchedIn] = useState(false);
  const [touchedOut, setTouchedOut] = useState(false);
  const inErr = amountError(inAmount, { max: walletBalance !== null ? Number(walletBalance) : undefined });
  const outErr = amountError(outAmount, { max: Number(vault.available_usdg) });

  if (disabled) return null;
  return (
    <section className="slab" aria-labelledby="funds-h">
      <h2 id="funds-h">Deposit and withdraw</h2>
      <p className="slab-help">Deposits come from your connected wallet. You can always withdraw what is not committed to an open job, even while frozen.</p>
      <div className="entry-pair" style={{ marginTop: 18, alignItems: "start" }}>
        <form
          className="entry-form"
          style={{ marginTop: 0 }}
          onSubmit={async (e) => {
            e.preventDefault();
            setTouchedIn(true);
            if (inErr) return;
            const ok = await run("Deposit USDG", () => deposit(parseUnits(inAmount.trim(), 6)));
            if (ok) {
              setIn("");
              setTouchedIn(false);
            }
          }}
        >
          <MoneyField label="Deposit" value={inAmount} onChange={setIn} error={touchedIn ? inErr : null} hint={walletBalance !== null ? `${money(walletBalance)} USDG in your wallet` : "Reading your wallet balance"} />
          <div className="action-line">
            <button type="submit" className="pill pill-mint pill-small">
              Deposit
            </button>
            {walletBalance !== null && Number(walletBalance) > 0 && (
              <button type="button" className="pill pill-quiet pill-small" onClick={() => setIn(walletBalance)}>
                Use all
              </button>
            )}
          </div>
        </form>
        <form
          className="entry-form"
          style={{ marginTop: 0 }}
          onSubmit={async (e) => {
            e.preventDefault();
            setTouchedOut(true);
            if (outErr) return;
            const ok = await run("Withdraw USDG", () => send([{ functionName: "withdraw", args: [account, parseUnits(outAmount.trim(), 6)] }]));
            if (ok) {
              setOut("");
              setTouchedOut(false);
            }
          }}
        >
          <MoneyField label="Withdraw to your wallet" value={outAmount} onChange={setOut} error={touchedOut ? outErr : null} hint={`${money(vault.available_usdg)} USDG available`} />
          <div className="action-line">
            <button type="submit" className="pill pill-small">
              Withdraw
            </button>
            {Number(vault.available_usdg) > 0 && (
              <button type="button" className="pill pill-quiet pill-small" onClick={() => setOut(vault.available_usdg)}>
                Use all
              </button>
            )}
          </div>
        </form>
      </div>
    </section>
  );
}
