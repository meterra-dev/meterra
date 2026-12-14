"use client";

import { useEffect, useRef, useState } from "react";

/** One H100 job on TensorGrid, billed by the second, from quote to settlement. */
const RATE = 2.19;
const RAN_SECONDS = 1 * 3600 + 22 * 60 + 5;
const COMMITTED = 6.6;
const DELIVERED = 3.0;

type Line = { kind: "row"; label: string; value: string; strong?: boolean } | { kind: "rule" } | { kind: "run" };

const LINES: Line[] = [
  { kind: "row", label: "Quote", value: `${RATE.toFixed(2)} / GPU hour` },
  { kind: "row", label: "Limit check", value: "passed" },
  { kind: "row", label: "Set aside", value: COMMITTED.toFixed(2) },
  { kind: "rule" },
  { kind: "row", label: "Started", value: "14:02:11" },
  { kind: "row", label: "Paid at start", value: "2.20" },
  { kind: "run" },
  { kind: "row", label: "Paid as it ran", value: "0.80" },
  { kind: "row", label: "Stopped", value: "15:24:16" },
  { kind: "rule" },
  { kind: "row", label: "Delivered", value: DELIVERED.toFixed(2), strong: true },
  { kind: "row", label: "Back to vault", value: (COMMITTED - DELIVERED).toFixed(2) },
  { kind: "row", label: "Fee, 1% of delivered", value: (DELIVERED * 0.01).toFixed(2) },
  { kind: "rule" },
  { kind: "row", label: "Settled", value: "block 1,284,551" },
  { kind: "row", label: "Receipt hash", value: "0x9c4e...07d2" },
];

const STEP_MS = 260;
const RUN_MS = 2400;

const clock = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  return `${h}h ${String(m).padStart(2, "0")}m ${String(sec).padStart(2, "0")}s`;
};

export function Receipt() {
  const [shown, setShown] = useState(0);
  const [ran, setRan] = useState(0);
  const [started, setStarted] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const timers = useRef<number[]>([]);

  const clear = () => {
    timers.current.forEach((t) => {
      clearTimeout(t);
      cancelAnimationFrame(t);
    });
    timers.current = [];
  };

  const print = () => {
    clear();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(LINES.length);
      setRan(RAN_SECONDS);
      return;
    }
    setShown(0);
    setRan(0);
    let at = 0;
    LINES.forEach((line, i) => {
      at += STEP_MS;
      timers.current.push(window.setTimeout(() => setShown(i + 1), at));
      if (line.kind === "run") {
        const begin = at;
        timers.current.push(
          window.setTimeout(() => {
            const t0 = performance.now();
            const tick = () => {
              const p = Math.min(1, (performance.now() - t0) / RUN_MS);
              setRan(Math.round(RAN_SECONDS * p));
              if (p < 1) timers.current.push(requestAnimationFrame(tick));
            };
            timers.current.push(requestAnimationFrame(tick));
          }, begin),
        );
        at += RUN_MS;
      }
    });
  };

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setStarted(true);
          io.disconnect();
        }
      },
      { threshold: 0.35 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      clear();
    };
  }, []);

  useEffect(() => {
    if (started) print();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started]);

  const done = shown >= LINES.length;
  const running = !done && shown > 0 && LINES[shown - 1]?.kind === "run";
  const cost = (RATE * ran) / 3600;

  return (
    <div className="receipt-wrap" ref={root}>
      <div className="receipt" role="img" aria-label="Example receipt: an H100 on TensorGrid ran 1 hour 22 minutes, 3.00 USDG delivered, 3.60 back to the vault, 0.03 fee, settled on chain.">
        <div className="receipt-head" aria-hidden="true">
          <img src="/mark.svg" alt="" width={22} height={22} />
          <span>Meterra receipt</span>
        </div>
        <p className="receipt-meta" aria-hidden="true">
          Job 7, H100 on TensorGrid
          <br />
          Vault 0x8b2e...41c0
        </p>
        <ol aria-hidden="true">
          {LINES.map((line, i) => {
            const cls = i < shown ? "" : " pending";
            if (line.kind === "rule") return <li key={i} className={`rule${cls}`} />;
            if (line.kind === "run")
              return (
                <li key={i} className={`receipt-row${running ? " live" : ""}${cls}`}>
                  <span>{running ? "Running" : "Ran"}</span>
                  <span>
                    {clock(ran)}
                    <small>
                      {cost.toFixed(2)} {running ? "so far" : "used"}
                    </small>
                  </span>
                </li>
              );
            return (
              <li key={i} className={`receipt-row${line.strong ? " strong" : ""}${cls}`}>
                <span>{line.label}</span>
                <span>{line.value}</span>
              </li>
            );
          })}
        </ol>
      </div>
      <button type="button" className="go-link reprint" onClick={print} style={{ visibility: done ? "visible" : "hidden" }}>
        Print it again
      </button>
    </div>
  );
}
