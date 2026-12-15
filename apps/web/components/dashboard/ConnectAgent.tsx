"use client";

import { useEffect, useState } from "react";
import { parseEther, parseUnits, type Address, type Hex } from "viem";
import { CopyButton } from "@/components/CopyButton";
import { addressUrl } from "@/lib/wallet";
import type { Send } from "./Controls";
import { money, type Runner, type VaultView } from "./types";
import { MoneyField, amountError } from "./ui";

type Os = "unix" | "windows";

export function installCommand(vault: string, os: Os): string {
  return os === "windows"
    ? `$env:METERRA_VAULT='${vault}'; irm https://www.meterra.site/install.ps1 | iex`
    : `curl -fsSL https://www.meterra.site/install.sh | sh -s ${vault}`;
}

/** The one command that installs Meterra on the agent's computer and sets the agent up for this vault. */
export function ConnectAgent({ vault }: { vault: VaultView }) {
  const [os, setOs] = useState<Os>("unix");
  useEffect(() => {
    if (/Windows/i.test(navigator.userAgent)) setOs("windows");
  }, []);
  const command = installCommand(vault.vault, os);

  return (
    <section className="slab" aria-labelledby="connect-agent-h">
      <h2 id="connect-agent-h">Connect an agent</h2>
      <p className="slab-help">
        Run this on the computer where your agent runs. It installs Meterra, makes the agent&apos;s wallet there and connects the
        agent apps it finds. Then it opens a link back here so you can approve the agent.
      </p>
      <div className="switch os-switch" role="tablist" aria-label="Agent's computer">
        {(
          [
            ["unix", "macOS or Linux"],
            ["windows", "Windows"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" role="tab" className="switch-option" aria-selected={os === id} onClick={() => setOs(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="snippet">
        <pre>
          <code>{command}</code>
        </pre>
        <CopyButton text={command} />
      </div>
      <p className="snippet-note">{os === "windows" ? "Paste it into PowerShell." : "Paste it into Terminal."} No Node.js needed.</p>
    </section>
  );
}

const DEFAULT_GAS_ETH = "0.0005";

function ethError(value: string): string | null {
  const v = value.trim();
  if (!v) return "Enter an amount, or 0 to skip.";
  if (!/^\d+(\.\d{1,18})?$/.test(v)) return "Use a number like 0.0005.";
  if (Number(v) > 0.1) return "An agent needs far less than this. 0.0005 ETH covers hundreds of transactions.";
  return null;
}

/** Opened from the link `meterra setup` prints: adds that agent with an allowance and sends it network fees. */
export function ApproveAgent({
  agent,
  vault,
  isOwner,
  account,
  run,
  send,
  fundAgent,
  agentBalance,
  onClose,
}: {
  agent: Address;
  vault: VaultView;
  isOwner: boolean;
  account: string | null;
  run: Runner;
  send: Send;
  fundAgent: (to: Address, wei: bigint) => Promise<Hex>;
  agentBalance: (who: Address) => Promise<bigint>;
  onClose: () => void;
}) {
  const onVault = vault.agents.find((a) => a.address.toLowerCase() === agent.toLowerCase());
  const defaultAllowance = Number(vault.policy.daily_limit_usdg) > 0 ? String(Number(vault.policy.daily_limit_usdg)) : "50";
  const [allowance, setAllowance] = useState(defaultAllowance);
  const [gas, setGas] = useState(DEFAULT_GAS_ETH);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hasGas, setHasGas] = useState<boolean | null>(null);
  const allowErr = amountError(allowance);
  const gasErr = ethError(gas);

  useEffect(() => {
    void agentBalance(agent)
      .then((b) => setHasGas(b > 0n))
      .catch(() => setHasGas(null));
  }, [agent, agentBalance, onVault?.active]);

  const ready = !!onVault?.active && hasGas !== false;

  return (
    <section className="slab ask-slab" aria-labelledby="approve-agent-h">
      <h2 id="approve-agent-h">{ready ? "Your agent is connected" : "Approve your agent"}</h2>
      <p className="slab-help">
        Agent{" "}
        <a className="hexaddr" href={addressUrl(agent)} target="_blank" rel="noopener">
          {agent}
        </a>
        {onVault ? `, ${money(onVault.allowance_usdg)} USDG allowance${onVault.active ? "" : ", turned off"}.` : ", not on the vault yet."}{" "}
        {ready ? "Ask your agent for a GPU in plain words." : "Its key stays on its own computer; you only approve what it may spend."}
      </p>

      {!ready && isOwner && (
        <form
          className="entry-form"
          onSubmit={async (e) => {
            e.preventDefault();
            setTouched(true);
            if (allowErr || gasErr) return;
            setBusy(true);
            try {
              if (!onVault?.active) {
                const ok = await run("Approve the agent", () => send([{ functionName: "setAgent", args: [agent, true, parseUnits(allowance.trim(), 6)] }]));
                if (!ok) return;
              }
              const wei = parseEther((gas.trim() || "0") as `${number}`);
              if (wei > 0n && hasGas !== true) {
                const ok = await run("Send the agent its network fees", () => fundAgent(agent, wei));
                if (ok) setHasGas(true);
              }
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="entry-pair">
            {!onVault?.active && (
              <MoneyField label="Allowance" value={allowance} onChange={setAllowance} error={touched ? allowErr : null} hint="The most it may commit in total. You can change it later." />
            )}
            {hasGas !== true && (
              <MoneyField label="Network fees" unit="ETH" value={gas} onChange={setGas} error={touched ? gasErr : null} hint="Sent from your wallet so the agent can make its vault calls" />
            )}
          </div>
          <div className="action-line">
            <button type="submit" className="pill pill-mint" disabled={busy}>
              {onVault?.active ? "Send network fees" : "Approve agent"}
            </button>
          </div>
        </form>
      )}
      {!ready && !isOwner && (
        <p className="entry-hint" style={{ marginTop: 12 }}>
          {account ? "The connected wallet does not own this vault. Connect the owner wallet to approve." : "Connect the owner wallet to approve."}
        </p>
      )}
      {ready && (
        <div className="action-line" style={{ marginTop: 16 }}>
          <button type="button" className="pill pill-small" onClick={onClose}>
            Done
          </button>
        </div>
      )}
    </section>
  );
}
