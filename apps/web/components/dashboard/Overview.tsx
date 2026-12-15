"use client";

import { FirstSteps } from "./FirstSteps";
import { MARKET_NAMES, duration, money, type JobView, type Runner, type VaultView } from "./types";

function Gauge({ label, used, total, text, hot }: { label: string; used: number; total: number; text: string; hot?: boolean }) {
  const pct = total > 0 ? Math.min(100, Math.max(0, (used / total) * 100)) : 0;
  return (
    <div className="usage-row">
      <div className="usage-labels">
        <span>{label}</span>
        <span>{text}</span>
      </div>
      <div className={hot && pct >= 80 ? "meter-bar over" : "meter-bar"} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={used}>
        <span style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function Overview({
  vault,
  jobs,
  isOwner,
  run,
  onFreeze,
  onTab,
  deposit,
  walletBalance,
}: {
  vault: VaultView;
  jobs: JobView[] | null;
  isOwner: boolean;
  run: Runner;
  onFreeze: (freeze: boolean) => Promise<`0x${string}`>;
  onTab: (tab: "activity" | "controls" | "agents") => void;
  deposit: (amount: bigint) => Promise<`0x${string}`>;
  walletBalance: string | null;
}) {
  const daily = Number(vault.policy.daily_limit_usdg);
  const spentToday = Number(vault.today.committed_usdg);
  const open = (jobs ?? []).filter((j) => j.status === "Open");
  const unset = daily === 0 && vault.approved_marketplaces.length === 0;

  return (
    <>
      {vault.frozen && (
        <div className="freeze-notice" role="status">
          <span>Spending is frozen. Agents cannot open jobs or pay until you unfreeze.</span>
          {isOwner && (
            <button type="button" className="pill pill-small" onClick={() => void run("Unfreeze the vault", () => onFreeze(false))}>
              Unfreeze
            </button>
          )}
        </div>
      )}

      {unset && isOwner && (
        <div className="slab" style={{ marginTop: 20 }}>
          <h2>Finish setting up</h2>
          <p className="slab-help">
            This vault has no limits yet, so no agent can spend. Set limits, approve marketplaces and payment addresses, then add
            an agent.
          </p>
          <div className="action-line" style={{ marginTop: 16 }}>
            <button type="button" className="pill pill-mint pill-small" onClick={() => onTab("controls")}>
              Set limits
            </button>
            <button type="button" className="pill pill-small" onClick={() => onTab("agents")}>
              Add an agent
            </button>
          </div>
        </div>
      )}

      {isOwner && !unset && <FirstSteps vault={vault} run={run} deposit={deposit} walletBalance={walletBalance} onAgents={() => onTab("agents")} />}

      <div className="twin">
        <div className="slab">
          <div className="slab-head">
            <h2>Available to spend</h2>
            {isOwner && !vault.frozen && (
              <button type="button" className="pill pill-alert pill-small" onClick={() => void run("Freeze the vault", () => onFreeze(true))}>
                Freeze spending
              </button>
            )}
          </div>
          <p className="headline-figure tnum">
            {money(vault.available_usdg)}
            <small>USDG</small>
          </p>
          <p className="dim" style={{ marginTop: 10, fontSize: 15 }}>
            {money(vault.balance_usdg)} USDG in the vault, {money(vault.committed_usdg)} committed to open jobs
            {vault.backup_funding && Number(vault.backup_funding.room_usdg) > 0 && <>, plus {money(vault.backup_funding.room_usdg)} of backup funding</>}
          </p>
          <div className="usage">
            <Gauge
              label="Committed today"
              used={spentToday}
              total={daily}
              hot
              text={daily > 0 ? `${money(vault.today.committed_usdg)} of ${money(vault.policy.daily_limit_usdg)}` : "No daily limit set"}
            />
            <Gauge
              label="Jobs open"
              used={vault.open_jobs}
              total={vault.policy.max_jobs_per_agent * Math.max(1, vault.agents.filter((a) => a.active).length)}
              text={`${vault.open_jobs} open, up to ${vault.policy.max_jobs_per_agent} per agent`}
            />
          </div>
        </div>

        <div className="slab">
          <h2>Limits</h2>
          <dl className="roster" style={{ margin: "14px 0 0" }}>
            {[
              ["Highest price per GPU hour", `${money(vault.policy.max_gpu_hourly_usdg)} USDG`],
              ["Most per job", `${money(vault.policy.max_per_job_usdg)} USDG`],
              ["Daily limit", `${money(vault.policy.daily_limit_usdg)} USDG`],
              ["Jobs at once", `${vault.policy.max_jobs_per_agent} per agent`],
              ["Marketplaces", vault.approved_marketplaces.map((m) => MARKET_NAMES[m] ?? m).join(", ") || "None approved"],
              ["GPUs", vault.approved_gpus.map((g) => (g === "JOB" ? "Per-job compute" : g)).join(", ") || "None approved"],
            ].map(([k, v]) => (
              <div key={k} style={{ display: "flex", justifyContent: "space-between", gap: 16, padding: "11px 0", borderBottom: "1px solid var(--raise-2)" }}>
                <dt className="dim">{k}</dt>
                <dd style={{ margin: 0, textAlign: "right", fontWeight: 600 }}>{v}</dd>
              </div>
            ))}
          </dl>
          {isOwner && (
            <button type="button" className="pill pill-quiet pill-small" style={{ marginTop: 16 }} onClick={() => onTab("controls")}>
              Change limits
            </button>
          )}
        </div>
      </div>

      <div className="slab" style={{ marginTop: 16 }}>
        <div className="slab-head">
          <h2>Running now</h2>
          <button type="button" className="pill pill-quiet pill-small" onClick={() => onTab("activity")}>
            All activity
          </button>
        </div>
        {jobs === null ? (
          <div className="job-tickets" aria-busy="true">
            {[0, 1].map((i) => (
              <div key={i} className="job-ticket" style={{ background: "var(--raise-2)" }}>
                <div className="shimmer" style={{ height: 14, width: "40%" }} />
                <div className="shimmer" style={{ height: 30, width: "60%" }} />
              </div>
            ))}
          </div>
        ) : open.length === 0 ? (
          <p className="nothing-yet">
            <strong>No jobs are open.</strong>
            When an agent rents a GPU or runs a job, it shows here with what it has committed and paid.
          </p>
        ) : (
          <div className="job-tickets">
            {open.map((j) => (
              <article key={j.job_id} className="job-ticket">
                <span className="ticket-market">
                  {MARKET_NAMES[j.marketplace] ?? "Unknown marketplace"}, job {j.job_id}
                </span>
                <span className="ticket-gpu">{j.gpu === "JOB" ? "Per-job" : j.gpu}</span>
                <dl>
                  <dt>Committed</dt>
                  <dd>{money(j.committed_usdg)} USDG</dd>
                  <dt>Paid so far</dt>
                  <dd>{money(j.paid_usdg)} USDG</dd>
                  <dt>Running for</dt>
                  <dd>{j.opened_at ? duration((Date.now() - Date.parse(j.opened_at)) / 1000) : "Unknown"}</dd>
                </dl>
              </article>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
