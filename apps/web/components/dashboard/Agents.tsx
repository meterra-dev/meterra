"use client";

import { useState } from "react";
import { getAddress, parseUnits, type Address } from "viem";
import { AgentSetup } from "@/components/AgentSetup";
import { addressUrl } from "@/lib/wallet";
import type { Send } from "./Controls";
import { money, type Runner, type VaultView } from "./types";
import { MoneyField, TextField, addressError, amountError } from "./ui";

export function Agents({ vault, isOwner, run, send }: { vault: VaultView; isOwner: boolean; run: Runner; send: Send }) {
  const [address, setAddress] = useState("");
  const [allowance, setAllowance] = useState("");
  const [touched, setTouched] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const addrErr = addressError(address);
  const allowErr = amountError(allowance, { allowZero: true });
  const existing = vault.agents.find((a) => a.address.toLowerCase() === address.toLowerCase());

  return (
    <div className="stack" style={{ marginTop: 24 }}>
      <section className="panel" aria-labelledby="agents-h">
        <h2 id="agents-h">Agents</h2>
        <p className="help">
          An agent&apos;s allowance is the most it may commit in total. Unused amounts return to it when jobs close, so it only
          shrinks by what was actually paid. Agents never hold the vault&apos;s money.
        </p>
        {vault.agents.length === 0 ? (
          <p className="empty">
            <strong>No agents yet.</strong>
            Create a new wallet for your agent, send it a little ETH for network fees, and add its address below.
          </p>
        ) : (
          <ul className="list">
            {vault.agents.map((a) => (
              <li key={a.address}>
                <div style={{ minWidth: 0 }}>
                  <a className="addr" href={addressUrl(a.address)} target="_blank" rel="noopener">
                    {a.address}
                  </a>
                  <div className="meta">
                    {a.active ? "Active" : "Turned off"}, {money(a.allowance_usdg)} USDG allowance left, {a.open_jobs} open {a.open_jobs === 1 ? "job" : "jobs"}
                  </div>
                </div>
                {isOwner && editing !== a.address && (
                  <div className="actions-row">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setEditing(a.address);
                        setEditValue(a.allowance_usdg);
                      }}
                    >
                      Change allowance
                    </button>
                    <button
                      type="button"
                      className={a.active ? "btn btn-danger btn-sm" : "btn btn-sm"}
                      onClick={() =>
                        void run(a.active ? "Turn the agent off" : "Turn the agent on", () =>
                          send([{ functionName: "setAgent", args: [a.address as Address, !a.active, parseUnits(a.allowance_usdg, 6)] }]),
                        )
                      }
                    >
                      {a.active ? "Turn off" : "Turn on"}
                    </button>
                  </div>
                )}
                {isOwner && editing === a.address && (
                  <form
                    className="actions-row"
                    style={{ width: "100%" }}
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (amountError(editValue, { allowZero: true })) return;
                      const ok = await run("Change the allowance", () =>
                        send([{ functionName: "setAgent", args: [a.address as Address, a.active, parseUnits(editValue.trim(), 6)] }]),
                      );
                      if (ok) setEditing(null);
                    }}
                  >
                    <div style={{ flex: "1 1 220px" }}>
                      <MoneyField label="New allowance" value={editValue} onChange={setEditValue} error={amountError(editValue, { allowZero: true })} />
                    </div>
                    <button type="submit" className="btn btn-primary btn-sm" style={{ alignSelf: "end" }}>
                      Save
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: "end" }} onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}

        {isOwner && (
          <form
            className="form"
            onSubmit={async (e) => {
              e.preventDefault();
              setTouched(true);
              if (addrErr || allowErr || existing) return;
              const ok = await run("Add the agent", () =>
                send([{ functionName: "setAgent", args: [getAddress(address), true, parseUnits(allowance.trim(), 6)] }]),
              );
              if (ok) {
                setAddress("");
                setAllowance("");
                setTouched(false);
              }
            }}
          >
            <h3>Add an agent</h3>
            <div className="form-row">
              <TextField
                label="Agent address"
                value={address}
                onChange={setAddress}
                placeholder="0x..."
                error={touched ? (addrErr ?? (existing ? "This agent is already on the vault. Change its allowance above." : null)) : null}
                hint="A new wallet used only by this agent"
              />
              <MoneyField label="Allowance" value={allowance} onChange={setAllowance} error={touched ? allowErr : null} hint="The most it may commit in total" />
            </div>
            <div className="actions-row">
              <button type="submit" className="btn btn-primary btn-sm">
                Add agent
              </button>
            </div>
          </form>
        )}
      </section>

      <section className="panel" aria-labelledby="connect-h">
        <h2 id="connect-h">Connect the agent</h2>
        <p className="help">
          Run Meterra next to the agent with its own key. This vault&apos;s address is already filled in; replace the key
          placeholder on the agent&apos;s machine only.
        </p>
        <AgentSetup vault={vault.vault} />
      </section>
    </div>
  );
}
