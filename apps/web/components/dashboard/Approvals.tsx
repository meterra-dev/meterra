"use client";

import { useState } from "react";
import { marketplaceId, type ApprovalRequest } from "@meterra/core";
import { addressUrl } from "@/lib/wallet";
import type { Send } from "./Controls";
import { MARKET_NAMES, type Runner, type VaultView } from "./types";

/**
 * Payment addresses an agent asked its owner to approve, opened from the link the agent sent. Each one is
 * explained before anything is signed, and all of them are approved in one transaction.
 */
export function Approvals({
  requests,
  vault,
  isOwner,
  account,
  run,
  send,
  onClose,
}: {
  requests: ApprovalRequest[];
  vault: VaultView;
  isOwner: boolean;
  account: string | null;
  run: Runner;
  send: Send;
  onClose: () => void;
}) {
  const [done, setDone] = useState(false);
  const isActive = (r: ApprovalRequest) =>
    vault.destinations.some((d) => d.address.toLowerCase() === r.address.toLowerCase() && d.marketplace === r.marketplace && d.active);
  const needed = requests.filter((r) => !isActive(r));
  const hours = vault.policy.destination_delay_hours;
  const agentAddresses = new Set(vault.agents.map((a) => a.address.toLowerCase()));

  return (
    <section className="slab ask-slab" aria-labelledby="ask-h" style={{ marginTop: 20 }}>
      <h2 id="ask-h">{needed.length === 0 ? "Payment addresses approved" : "Your agent needs your approval"}</h2>
      <p className="slab-help">
        {needed.length === 0
          ? "Your agent can pay these now. Ask it to try again."
          : `Agents can only pay addresses you approve. ${needed.length === 1 ? "This one is" : "These are"} what your agent needs for the work it was asked to do.`}
      </p>
      <ul className="roster">
        {requests.map((r) => {
          const name = MARKET_NAMES[r.marketplace] ?? r.marketplace;
          const active = isActive(r);
          return (
            <li key={`${r.address}:${r.marketplace}`}>
              <div style={{ minWidth: 0 }}>
                <div className="ask-what">{r.payer ? `Your agent's payment wallet for ${name}` : `Payment address for ${name}`}</div>
                <a className="hexaddr" href={addressUrl(r.address)} target="_blank" rel="noopener">
                  {r.address}
                </a>
                <div className="roster-meta">
                  {active
                    ? "Approved"
                    : r.payer
                      ? `${name} only takes payments a normal wallet signs, so the vault sends each job's exact price here just before your agent pays. Your agent controls this wallet, so approving it trusts the agent with up to its allowance.`
                      : `Your agent pays ${name} here. Payments still follow every limit you set.`}
                  {!active && agentAddresses.has(r.address.toLowerCase()) && " This is also one of your agent addresses."}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="action-line" style={{ marginTop: 16 }}>
        {needed.length > 0 && isOwner && !done && (
          <button
            type="button"
            className="pill pill-mint pill-small"
            onClick={async () => {
              const ok = await run(needed.length === 1 ? "Approve the address" : "Approve the addresses", () =>
                send(needed.map((r) => ({ functionName: "proposeDestination", args: [r.address, marketplaceId(r.marketplace)] }))),
              );
              if (ok) setDone(true);
            }}
          >
            {needed.length === 1 ? "Approve" : `Approve all ${needed.length}`}
          </button>
        )}
        <button type="button" className="pill pill-quiet pill-small" onClick={onClose}>
          {needed.length === 0 || done ? "Close" : "Not now"}
        </button>
      </div>
      {needed.length > 0 && !isOwner && (
        <p className="entry-hint" style={{ marginTop: 12 }}>
          {account
            ? "The connected wallet does not own this vault. Connect the owner wallet to approve."
            : "Connect the owner wallet to approve."}
        </p>
      )}
      {done && needed.length > 0 && hours > 0 && (
        <p className="entry-hint" style={{ marginTop: 12 }}>
          Approved. Your agent can pay {needed.length === 1 ? "it" : "them"} in {hours} hours, the waiting period you set.
        </p>
      )}
    </section>
  );
}
