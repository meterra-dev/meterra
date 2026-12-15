"use client";

import { useState } from "react";
import { parseUnits } from "viem";
import { money, type Runner, type VaultView } from "./types";
import { MoneyField, amountError } from "./ui";

/** The three steps from a new vault to a first rental. Shown to the owner until all three are done. */
export function FirstSteps({
  vault,
  run,
  deposit,
  walletBalance,
  onAgents,
}: {
  vault: VaultView;
  run: Runner;
  deposit: (amount: bigint) => Promise<`0x${string}`>;
  walletBalance: string | null;
  onAgents: () => void;
}) {
  const funded = Number(vault.balance_usdg) > 0;
  const hasAgent = vault.agents.length > 0;
  const used = vault.job_count > 0;
  const [amount, setAmount] = useState("");
  const [touched, setTouched] = useState(false);
  const err = amountError(amount, { max: walletBalance !== null ? Number(walletBalance) : undefined });

  if (funded && hasAgent && used) return null;
  const next = !funded ? 1 : !hasAgent ? 2 : 3;

  return (
    <section className="slab" aria-labelledby="steps-h" style={{ marginTop: 20 }}>
      <h2 id="steps-h">Get your agent renting</h2>
      <ol className="first-steps">
        <li data-state={funded ? "done" : "now"}>
          <div className="step-head">
            <strong>Add USDG</strong>
            {funded && <span className="step-done">Done, {money(vault.balance_usdg)} USDG in the vault</span>}
          </div>
          {!funded && (
            <>
              <p>Agents can only spend what is in the vault. One confirmation in your wallet.</p>
              <form
                className="step-form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setTouched(true);
                  if (err) return;
                  const ok = await run("Add USDG", () => deposit(parseUnits(amount.trim(), 6)));
                  if (ok) {
                    setAmount("");
                    setTouched(false);
                  }
                }}
              >
                <MoneyField
                  label="Amount"
                  value={amount}
                  onChange={setAmount}
                  error={touched ? err : null}
                  hint={
                    walletBalance === null
                      ? "Reading your wallet balance"
                      : Number(walletBalance) > 0
                        ? `${money(walletBalance)} USDG in your wallet`
                        : "Your wallet has no USDG on Robinhood Chain yet"
                  }
                />
                <button type="submit" className="pill pill-mint pill-small">
                  Add USDG
                </button>
              </form>
            </>
          )}
        </li>
        <li data-state={hasAgent ? "done" : next === 2 ? "now" : "later"}>
          <div className="step-head">
            <strong>Connect your agent</strong>
            {hasAgent && <span className="step-done">Done</span>}
          </div>
          {!hasAgent && (
            <>
              <p>One command on your agent&apos;s computer installs Meterra and sends you a link to approve the agent.</p>
              {next === 2 && (
                <button type="button" className="pill pill-mint pill-small" onClick={onAgents}>
                  Get the command
                </button>
              )}
            </>
          )}
        </li>
        <li data-state={used ? "done" : next === 3 ? "now" : "later"}>
          <div className="step-head">
            <strong>Ask it for a GPU</strong>
          </div>
          <p>
            Tell your agent what you need in plain words, such as &ldquo;rent an RTX 4090 for an hour&rdquo;. It compares TensorGrid, Latens
            and idlex and pays from the vault within your limits. The first time it uses a marketplace, it sends you a link to approve that
            marketplace&apos;s payment address.
          </p>
        </li>
      </ol>
    </section>
  );
}
