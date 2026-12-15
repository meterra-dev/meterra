"use client";

import { useCallback, useState } from "react";
import { getAddress, parseUnits, type Address, type Hex } from "viem";
import { AgentSetup } from "@/components/AgentSetup";
import { NewAgent } from "./NewAgent";
import { addressUrl } from "@/lib/wallet";
import type { Send } from "./Controls";
import { money, type Runner, type VaultView } from "./types";
import { MoneyField, TextField, addressError, amountError } from "./ui";

export function Agents({
  vault,
  isOwner,
  run,
  send,
  fundAgent,
}: {
  vault: VaultView;
  isOwner: boolean;
  run: Runner;
  send: Send;
  fundAgent: (to: Address, wei: bigint) => Promise<Hex>;
}) {
  const [showingNew, setShowingNew] = useState(false);
  const onReadyChange = useCallback((v: boolean) => setShowingNew(v), []);
  const [address, setAddress] = useState("");
  const [allowance, setAllowance] = useState("");
  const [touched, setTouched] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const addrErr = addressError(address);
  const allowErr = amountError(allowance, { allowZero: true });
  const existing = vault.agents.find((a) => a.address.toLowerCase() === address.toLowerCase());

  return (
    <div className="pile" style={{ marginTop: 24 }}>
      {isOwner && <NewAgent vault={vault} run={run} send={send} fundAgent={fundAgent} onReadyChange={onReadyChange} />}
      <section className="slab" aria-labelledby="agents-h">
        <h2 id="agents-h">Agents</h2>
        <p className="slab-help">
          An agent&apos;s allowance is the most it may commit in total. Unused amounts return to it when jobs close, so it only shrinks by
          what was actually paid. Agents never hold the vault&apos;s money.
        </p>
        {vault.agents.length === 0 ? (
          <p className="nothing-yet">
            <strong>No agents yet.</strong>
            {isOwner ? "Create one above. It takes two confirmations in your wallet." : "The owner adds agents here."}
          </p>
        ) : (
          <ul className="roster">
            {vault.agents.map((a) => (
              <li key={a.address}>
                <div style={{ minWidth: 0 }}>
                  <a className="hexaddr" href={addressUrl(a.address)} target="_blank" rel="noopener">
                    {a.address}
                  </a>
                  <div className="roster-meta">
                    {a.active ? "Active" : "Turned off"}, {money(a.allowance_usdg)} USDG allowance left, {a.open_jobs} open{" "}
                    {a.open_jobs === 1 ? "job" : "jobs"}
                  </div>
                </div>
                {isOwner && editing !== a.address && (
                  <div className="action-line">
                    <button
                      type="button"
                      className="pill pill-quiet pill-small"
                      onClick={() => {
                        setEditing(a.address);
                        setEditValue(a.allowance_usdg);
                      }}
                    >
                      Change allowance
                    </button>
                    <button
                      type="button"
                      className={a.active ? "pill pill-alert pill-small" : "pill pill-small"}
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
                    className="action-line"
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
                      <MoneyField
                        label="New allowance"
                        value={editValue}
                        onChange={setEditValue}
                        error={amountError(editValue, { allowZero: true })}
                      />
                    </div>
                    <button type="submit" className="pill pill-mint pill-small" style={{ alignSelf: "end" }}>
                      Save
                    </button>
                    <button
                      type="button"
                      className="pill pill-quiet pill-small"
                      style={{ alignSelf: "end" }}
                      onClick={() => setEditing(null)}
                    >
                      Cancel
                    </button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}

        {isOwner && (
          <details className="other-way">
            <summary>Use a wallet you already have</summary>
            <form
              className="entry-form"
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
              <div className="entry-pair">
                <TextField
                  label="Agent address"
                  value={address}
                  onChange={setAddress}
                  placeholder="0x..."
                  error={
                    touched ? (addrErr ?? (existing ? "This agent is already on the vault. Change its allowance above." : null)) : null
                  }
                  hint="A new wallet used only by this agent"
                />
                <MoneyField
                  label="Allowance"
                  value={allowance}
                  onChange={setAllowance}
                  error={touched ? allowErr : null}
                  hint="The most it may commit in total"
                />
              </div>
              <div className="action-line">
                <button type="submit" className="pill pill-mint pill-small">
                  Add agent
                </button>
              </div>
            </form>
          </details>
        )}
      </section>

      {!showingNew && vault.agents.length > 0 && (
        <section className="slab" aria-labelledby="connect-h">
          <h2 id="connect-h">Connect an existing agent</h2>
          <p className="slab-help">
            This vault&apos;s address is filled in. Replace the key placeholder with the agent&apos;s private key on the agent&apos;s own
            machine.
          </p>
          <AgentSetup vault={vault.vault} />
        </section>
      )}
    </div>
  );
}
