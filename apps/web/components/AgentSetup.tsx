"use client";

import { useId, useRef, useState } from "react";
import { SETUPS } from "@/lib/setups";

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  return (
    <button
      type="button"
      className="copy-button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setState("copied");
        } catch {
          setState("failed");
        }
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setState("idle"), 2000);
      }}
    >
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : label}</span>
    </button>
  );
}

export function AgentSetup({ vault, agentKey }: { vault?: string; agentKey?: string }) {
  const [active, setActive] = useState<string>(SETUPS[0].id);
  const base = useId();
  const setup = SETUPS.find((s) => s.id === active)!;
  let code: string = setup.code;
  if (vault) code = code.replaceAll("0xYourVault", vault);
  if (agentKey) code = code.replaceAll("0xAgentPrivateKey", agentKey);

  return (
    <div>
      <div className="frameworks" role="tablist" aria-label="Agent framework">
        {SETUPS.map((s) => (
          <button
            key={s.id}
            id={`${base}-${s.id}`}
            type="button"
            role="tab"
            className="framework"
            aria-selected={s.id === active}
            aria-controls={`${base}-panel`}
            tabIndex={s.id === active ? 0 : -1}
            onClick={() => setActive(s.id)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
              const i = SETUPS.findIndex((x) => x.id === active);
              const next = SETUPS[(i + (e.key === "ArrowRight" ? 1 : SETUPS.length - 1)) % SETUPS.length]!;
              setActive(next.id);
              document.getElementById(`${base}-${next.id}`)?.focus();
            }}
          >
            {s.label}
          </button>
        ))}
      </div>
      <div id={`${base}-panel`} role="tabpanel" aria-labelledby={`${base}-${active}`}>
        <div className="snippet">
          <pre>
            <code>{code}</code>
          </pre>
          <CopyButton text={code} />
        </div>
        <p className="snippet-note">{setup.note}</p>
      </div>
    </div>
  );
}
