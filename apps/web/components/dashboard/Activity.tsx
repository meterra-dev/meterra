"use client";

import { addressUrl } from "@/lib/wallet";
import { MARKET_NAMES, duration, money, type JobView, type Runner } from "./types";

export function Activity({
  jobs,
  isOwner,
  run,
  onClose,
  error,
}: {
  jobs: JobView[] | null;
  isOwner: boolean;
  run: Runner;
  onClose: (jobId: string) => Promise<`0x${string}`>;
  error: string | null;
}) {
  const totals = (jobs ?? []).reduce(
    (t, j) => ({ paid: t.paid + Number(j.paid_usdg), fees: t.fees + Number(j.fee_usdg), refunded: t.refunded + Number(j.refunded_usdg) }),
    { paid: 0, fees: 0, refunded: 0 },
  );
  return (
    <div className="panel" style={{ marginTop: 24 }}>
      <div className="panel-head">
        <h2>Compute and payments</h2>
        {jobs && jobs.length > 0 && (
          <span className="muted num" style={{ fontSize: 15 }}>
            {money(String(totals.paid))} USDG paid, {money(String(totals.refunded))} refunded, {money(String(totals.fees))} in fees
          </span>
        )}
      </div>
      <p className="help">
        Every purchase is a vault job. Committed is what the job set aside; paid is what reached the marketplace. Closing a job
        returns the rest.
      </p>
      {error && (
        <p className="empty" role="alert">
          <strong>Could not load jobs.</strong>
          {error}
        </p>
      )}
      {!error && jobs === null && (
        <div style={{ marginTop: 16 }} aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton" style={{ height: 40, marginTop: 8 }} />
          ))}
        </div>
      )}
      {!error && jobs !== null && jobs.length === 0 && (
        <p className="empty">
          <strong>No purchases yet.</strong>
          Once an agent is connected and buys compute, each job and its payments appear here.
        </p>
      )}
      {!error && jobs !== null && jobs.length > 0 && (
        <div className="data-table-wrap" role="region" aria-label="Jobs" tabIndex={0}>
          <table className="data">
            <thead>
              <tr>
                <th>Job</th>
                <th>Marketplace</th>
                <th>GPU</th>
                <th>Status</th>
                <th className="n">Committed</th>
                <th className="n">Paid</th>
                <th className="n">Delivered</th>
                <th className="n">Fee</th>
                <th>Opened</th>
                <th>Agent</th>
                {isOwner && <th />}
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.job_id}>
                  <td className="num">{j.job_id}</td>
                  <td>{MARKET_NAMES[j.marketplace] ?? "Unknown"}</td>
                  <td>{j.gpu === "JOB" ? "Per-job" : j.gpu.startsWith("0x") ? "Unlisted" : j.gpu}</td>
                  <td>
                    <span className={`status ${j.status}`}>{j.status}</span>
                  </td>
                  <td className="n">{money(j.committed_usdg)}</td>
                  <td className="n">{money(j.paid_usdg)}</td>
                  <td className="n">{j.status === "Open" ? "Running" : duration(j.delivered_seconds)}</td>
                  <td className="n">{money(j.fee_usdg)}</td>
                  <td>{j.opened_at ? new Date(j.opened_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : ""}</td>
                  <td>
                    <a className="addr" href={addressUrl(j.agent)} rel="noopener" target="_blank">
                      {j.agent.slice(0, 6)}...{j.agent.slice(-4)}
                    </a>
                  </td>
                  {isOwner && (
                    <td>
                      {j.status === "Open" && (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void run(`Close job ${j.job_id}`, () => onClose(j.job_id))}>
                          Close job
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
