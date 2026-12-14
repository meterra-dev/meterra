"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const GPUS = ["H100", "A100", "H200", "L40S", "RTX 4090"] as const;
const DURATIONS = [
  { minutes: 60, label: "1 hour" },
  { minutes: 240, label: "4 hours" },
  { minutes: 1440, label: "1 day" },
];
const NAMES: Record<string, string> = { tensorgrid: "TensorGrid", latens: "Latens", idlex: "idlex" };
/** The example owner limit drawn on the dial, per GPU hour. */
const EXAMPLE_LIMIT = 4;

interface ApiOffer {
  offer_id: string;
  marketplace: string;
  gpu: string;
  gpu_count: number;
  per_gpu_hour_usdg: string;
  estimated_total_usdg: string;
  billed_minutes: number;
  billing: string;
  rentable: boolean;
  not_rentable_reason: string | null;
  location: string | null;
  provider: string | null;
}
interface ApiResult {
  offers: ApiOffer[];
  sources: { marketplace: string; ok: boolean; count: number; error: string | null }[];
  fetched_at: string;
}

type State = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; data: ApiResult };

function niceMax(v: number): number {
  const steps = [2, 4, 5, 8, 10, 15, 20, 30, 40, 50, 80, 100];
  return steps.find((s) => s >= v) ?? Math.ceil(v / 50) * 50;
}

const fmt = (n: number) => (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2));

export function LiveMeter() {
  const [gpu, setGpu] = useState<(typeof GPUS)[number]>("H100");
  const [minutes, setMinutes] = useState(60);
  const [state, setState] = useState<State>({ kind: "loading" });
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    setState({ kind: "loading" });
    try {
      const res = await fetch(`/api/v1/offers?gpu=${encodeURIComponent(gpu)}&duration_minutes=${minutes}&limit=20`);
      const body = await res.json();
      if (id !== request.current) return;
      if (!res.ok) throw new Error(body?.error ?? `The offers service answered ${res.status}`);
      const data = body as ApiResult;
      if (data.sources.length > 0 && data.sources.every((s) => !s.ok)) {
        throw new Error("None of the marketplaces answered just now.");
      }
      setState({ kind: "ready", data });
    } catch (error) {
      if (id !== request.current) return;
      setState({ kind: "error", message: (error as Error).message || "Could not reach the offers service." });
    }
  }, [gpu, minutes]);

  useEffect(() => {
    void load();
  }, [load]);

  const offers = state.kind === "ready" ? state.data.offers : [];
  const rentable = offers.filter((o) => o.rentable);
  const best = rentable[0] ?? offers[0];
  const bestPrice = best ? Number(best.per_gpu_hour_usdg) : null;
  const scaleMax = useMemo(() => niceMax(Math.max(EXAMPLE_LIMIT * 1.5, ...offers.slice(0, 6).map((o) => Number(o.per_gpu_hour_usdg) * 1.1))), [offers]);
  const angle = bestPrice === null ? 0 : Math.min(1, bestPrice / scaleMax) * 180;
  const limitAngle = (Math.min(EXAMPLE_LIMIT, scaleMax) / scaleMax) * 180;
  const ticks = Array.from({ length: 11 }, (_, i) => i / 10);

  const point = (frac: number, r: number) => {
    const a = Math.PI - frac * Math.PI;
    return [210 + r * Math.cos(a), 210 - r * Math.sin(a)] as const;
  };
  const [lx, ly] = point(limitAngle / 180, 186);
  const [ex, ey] = point(1, 186);

  return (
    <section className="meter" aria-labelledby="meter-title">
      <div className="meter-head">
        <h2 id="meter-title">Live GPU prices</h2>
        <p>Read from the marketplaces as you look</p>
      </div>

      <div className="chips" role="group" aria-label="GPU model">
        {GPUS.map((g) => (
          <button key={g} type="button" className="chip" aria-pressed={g === gpu} onClick={() => setGpu(g)}>
            {g}
          </button>
        ))}
      </div>

      <div className="dial" aria-hidden={state.kind !== "ready"}>
        <svg viewBox="0 0 420 236" role="img" aria-label={bestPrice !== null ? `Cheapest ${gpu}: ${fmt(bestPrice)} USDG per GPU hour` : "Loading prices"}>
          <path d="M14 210A196 196 0 0 1 406 210Z" fill="#F6F1E7" />
          <path d={`M${lx} ${ly}A186 186 0 0 1 ${ex} ${ey}`} fill="none" stroke="#FF5A1F" strokeWidth="12" />
          {ticks.map((t) => {
            const [x1, y1] = point(t, 172);
            const [x2, y2] = point(t, t % 0.5 === 0 ? 150 : 160);
            return <line key={t} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#1B1230" strokeWidth={t % 0.5 === 0 ? 4 : 2.5} strokeLinecap="round" />;
          })}
          <text x="44" y="204" fontSize="15" fill="#5F5672" fontFamily="var(--text)">0</text>
          <text x="376" y="204" fontSize="15" fill="#5F5672" fontFamily="var(--text)" textAnchor="end">{scaleMax}</text>
          <g className="needle" style={{ transform: `rotate(${angle}deg)` }}>
            <path d="M210 210L74 210" stroke="#1B1230" strokeWidth="18" strokeLinecap="round" />
          </g>
          <circle cx="210" cy="210" r="30" fill="#1B1230" />
        </svg>
        <div className="dial-readout" aria-live="polite">
          {state.kind === "loading" && <div className="skeleton" style={{ height: 52, width: 180, margin: "0 auto" }} />}
          {state.kind === "ready" && bestPrice !== null && (
            <>
              <div className="price num">{fmt(bestPrice)}</div>
              <p className="unit">
                USDG per GPU hour, cheapest {best!.rentable ? "rentable" : "listed"} {gpu} on {NAMES[best!.marketplace]}
              </p>
            </>
          )}
          {state.kind === "ready" && bestPrice === null && <p className="unit">No {gpu} offers are listed right now.</p>}
          {state.kind === "error" && (
            <p className="unit" role="alert">
              {state.message}{" "}
              <button type="button" className="chip" onClick={() => void load()} style={{ marginTop: 10 }}>
                Try again
              </button>
            </p>
          )}
        </div>
      </div>

      <div className="chips" role="group" aria-label="How long" style={{ marginTop: 22 }}>
        {DURATIONS.map((d) => (
          <button key={d.minutes} type="button" className="chip" aria-pressed={d.minutes === minutes} onClick={() => setMinutes(d.minutes)}>
            {d.label}
          </button>
        ))}
      </div>

      <ul className="offer-list" aria-busy={state.kind === "loading"}>
        {state.kind === "loading" &&
          [0, 1, 2].map((i) => (
            <li key={i}>
              <div className="skeleton" style={{ height: 18, width: "60%" }} />
              <div className="skeleton" style={{ height: 14, width: "40%" }} />
              <div className="cost">
                <div className="skeleton" style={{ height: 18, width: 72 }} />
              </div>
            </li>
          ))}
        {state.kind === "ready" &&
          offers.slice(0, 4).map((o) => {
            const per = Number(o.per_gpu_hour_usdg);
            return (
              <li key={o.offer_id}>
                <span className="where">
                  {NAMES[o.marketplace]} <span style={{ fontWeight: 400 }}>{o.gpu_count > 1 ? `${o.gpu_count} x ${o.gpu}` : o.gpu}</span>
                </span>
                <span className="detail">
                  {[o.provider, o.location].filter(Boolean).join(", ") || "Location not stated"}
                  {o.rentable ? "" : `. ${o.not_rentable_reason ?? "Not rentable now"}`}
                  {per > EXAMPLE_LIMIT ? ". Above the example limit" : ""}
                </span>
                <span className="cost">
                  {o.estimated_total_usdg} USDG
                  <small>
                    {fmt(per)}/GPU-h, billed {o.billing === "per_hour" ? "by the hour" : "by the second"}
                  </small>
                </span>
              </li>
            );
          })}
        {state.kind === "ready" && offers.length === 0 && <li>No offers match. Try another GPU.</li>}
      </ul>

      {state.kind === "ready" && (
        <div className="meter-foot">
          <span style={{ display: "inline-flex", gap: 14, flexWrap: "wrap" }}>
            {state.data.sources.map((s) => (
              <span key={s.marketplace} className="source-state" title={s.error ?? undefined}>
                <span className={s.ok ? "dot" : "dot off"} aria-hidden="true" />
                {NAMES[s.marketplace]} {s.ok ? `${s.count} offers` : "not answering"}
              </span>
            ))}
          </span>
          <span>Orange arc: above an example limit of {EXAMPLE_LIMIT} USDG per GPU hour</span>
        </div>
      )}
    </section>
  );
}
