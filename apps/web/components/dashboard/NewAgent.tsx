"use client";

import { useEffect, useState } from "react";
import { parseEther, parseUnits, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { AgentSetup } from "@/components/AgentSetup";
import { addressUrl } from "@/lib/wallet";
import type { Send } from "./Controls";
import { money, type Runner, type VaultView } from "./types";
import { MoneyField, amountError } from "./ui";

/** An agent made in this browser, kept for this tab only until the owner has copied its key. */
interface Draft {
  key: Hex;
  address: Address;
  added: boolean;
  funded: boolean;
}

const DEFAULT_GAS_ETH = "0.0005";

function ethError(value: string): string | null {
  const v = value.trim();
  if (!v) return "Enter an amount, or 0 to skip.";
  if (!/^\d+(\.\d{1,18})?$/.test(v)) return "Use a number like 0.0005.";
  if (Number(v) > 0.1) return "An agent needs far less than this. 0.0005 ETH covers hundreds of transactions.";
  return null;
}

export function NewAgent({
  vault,
  run,
  send,
  fundAgent,
  onReadyChange,
}: {
  vault: VaultView;
  run: Runner;
  send: Send;
  fundAgent: (to: Address, wei: bigint) => Promise<Hex>;
  onReadyChange: (showing: boolean) => void;
}) {
  const storeKey = `meterra.newAgent.${vault.vault.toLowerCase()}`;
  const [draft, setDraft] = useState<Draft | null>(null);
  const defaultAllowance = Number(vault.policy.daily_limit_usdg) > 0 ? String(Number(vault.policy.daily_limit_usdg)) : "50";
  const [allowance, setAllowance] = useState(defaultAllowance);
  const [gas, setGas] = useState(DEFAULT_GAS_ETH);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);

  // Restore an agent made in this tab before a reload, so its key is not lost before it was copied.
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(storeKey);
      if (saved) setDraft(JSON.parse(saved) as Draft);
    } catch {
      // Storage is unavailable; the flow still works within this page view.
    }
  }, [storeKey]);

  useEffect(() => onReadyChange(!!draft), [draft, onReadyChange]);

  const keep = (d: Draft | null) => {
    setDraft(d);
    try {
      if (d) sessionStorage.setItem(storeKey, JSON.stringify(d));
      else sessionStorage.removeItem(storeKey);
    } catch {
      // See above.
    }
  };

  const allowErr = amountError(allowance);
  const gasErr = ethError(gas);

  async function addAndFund(d: Draft) {
    let current = d;
    if (!current.added) {
      const ok = await run("Add the agent", () =>
        send([{ functionName: "setAgent", args: [current.address, true, parseUnits(allowance.trim(), 6)] }]),
      );
      if (!ok) return;
      current = { ...current, added: true };
      keep(current);
    }
    if (!current.funded) {
      const wei = parseEther((gas.trim() || "0") as `${number}`);
      if (wei > 0n) {
        const ok = await run("Send the agent its network fees", () => fundAgent(current.address, wei));
        if (!ok) return;
      }
      keep({ ...current, funded: true });
    }
  }

  if (draft) {
    const ready = draft.added && draft.funded;
    return (
      <section className="slab ready-slab" aria-labelledby="ready-h">
        <h2 id="ready-h">{ready ? "Your agent is ready" : "Finish adding your agent"}</h2>
        <p className="slab-help">
          Agent address{" "}
          <a className="hexaddr" href={addressUrl(draft.address)} target="_blank" rel="noopener">
            {draft.address}
          </a>
          {draft.added
            ? `, ${money(vault.agents.find((a) => a.address.toLowerCase() === draft.address.toLowerCase())?.allowance_usdg ?? allowance)} USDG allowance`
            : ", not on the vault yet"}
          {draft.added && !draft.funded ? ", no network fees sent yet." : "."}
        </p>
        {!ready && (
          <div className="action-line" style={{ marginTop: 14 }}>
            <button
              type="button"
              className="pill pill-mint pill-small"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await addAndFund(draft);
                setBusy(false);
              }}
            >
              {draft.added ? "Send network fees" : "Add it to the vault"}
            </button>
          </div>
        )}
        <h3 className="ready-step">Paste this into your agent app</h3>
        <p className="slab-help">
          It holds the agent&apos;s private key, which exists only in this browser tab until you click Done, so copy it now. Then ask your
          agent for a GPU in plain words. When it needs you to approve a payment address, it sends you a link that opens here.
        </p>
        <AgentSetup vault={vault.vault} agentKey={draft.key} />
        <div className="action-line" style={{ marginTop: 18 }}>
          <button type="button" className="pill pill-small" onClick={() => keep(null)}>
            Done, I copied it
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="slab" aria-labelledby="new-agent-h">
      <h2 id="new-agent-h">Create an agent</h2>
      <p className="slab-help">
        Makes a new wallet for your agent in this browser, adds it to the vault and sends it a little ETH for network fees. You get one
        command to paste into your agent app. Two confirmations in your wallet.
      </p>
      <form
        className="entry-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setTouched(true);
          if (allowErr || gasErr) return;
          const key = generatePrivateKey();
          const d: Draft = { key, address: privateKeyToAddress(key), added: false, funded: false };
          keep(d);
          setBusy(true);
          await addAndFund(d);
          setBusy(false);
        }}
      >
        <div className="entry-pair">
          <MoneyField
            label="Allowance"
            value={allowance}
            onChange={setAllowance}
            error={touched ? allowErr : null}
            hint="The most it may commit in total. You can change it later."
          />
          <MoneyField
            label="Network fees"
            unit="ETH"
            value={gas}
            onChange={setGas}
            error={touched ? gasErr : null}
            hint="Sent from your wallet to the agent's"
          />
        </div>
        <div className="action-line">
          <button type="submit" className="pill pill-mint" disabled={busy}>
            Create agent
          </button>
        </div>
      </form>
    </section>
  );
}
