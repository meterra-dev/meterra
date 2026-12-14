"use client";

import { useRef, useState } from "react";

/** One command, set large, with a small copy control beside it. */
export function ConnectLine({ command }: { command: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const label = state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy the command";
  return (
    <div className="plug-line">
      <code className="plug-command">
        <span aria-hidden="true" className="plug-prompt">
          ${" "}
        </span>
        {command}
      </code>
      <button
        type="button"
        className="plug-copy"
        aria-label={label}
        title={label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(command);
            setState("copied");
          } catch {
            setState("failed");
          }
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setState("idle"), 2000);
        }}
      >
        {state === "copied" ? (
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
            <path d="M3.5 9.5L7.5 13.5L14.5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : (
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
            <rect x="6" y="6" width="9" height="9" rx="1" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <path d="M3 12V4a1 1 0 0 1 1-1h8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        )}
        <span className="offscreen" aria-live="polite">
          {state === "copied" ? "Copied" : ""}
        </span>
      </button>
    </div>
  );
}
