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
  const valueFrac = bestPrice === null ? 0 : Math.min(1, bestPrice / scaleMax);
  const limitFrac = Math.min(EXAMPLE_LIMIT, scaleMax) / scaleMax;
  const ticks = Array.from({ length: 11 }, (_, i) => i / 10);

  // The dial is the critter's eye: a white face, a dark pupil and one needle, sweeping 270 degrees.
  const SWEEP = 270;
  const C = 200;
  const deg = (frac: number) => -SWEEP / 2 + frac * SWEEP;
  const point = (frac: number, r: number) => {
    const a = (deg(frac) * Math.PI) / 180;
    return [C + r * Math.sin(a), C - r * Math.cos(a)] as const;
  };
  const arc = (from: number, to: number, r: number) => {
    const [x1, y1] = point(from, r);
    const [x2, y2] = point(to, r);
    return `M${x1.toFixed(2)} ${y1.toFixed(2)}A${r} ${r} 0 ${(to - from) * SWEEP > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
  };
  const [zx, zy] = point(0, 150);
  const [mx, my] = point(1, 150);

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

      <div className="meter-body">
        <div className="dial" aria-hidden={state.kind !== "ready"}>
          <svg viewBox="0 0 400 400" role="img" aria-label={bestPrice !== null ? `Cheapest ${gpu}: ${fmt(bestPrice)} USDG per GPU hour` : "Loading prices"}>
            <circle cx={C} cy={C} r="196" fill="#FFFFFF" />
            <path d={arc(0, limitFrac, 168)} fill="none" stroke="#3DEBB0" strokeWidth="16" />
            {limitFrac < 1 && <path d={arc(limitFrac, 1, 168)} fill="none" stroke="#FF8A6B" strokeWidth="16" />}
            {ticks.map((t) => {
              const major = t === 0 || t === 0.5 || t === 1;
              const [x1, y1] = point(t, 148);
              const [x2, y2] = point(t, major ? 126 : 136);
              return <line key={t} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#16191D" strokeWidth={major ? 5 : 3} strokeLinecap="round" />;
            })}
            <text x={zx + 4} y={zy + 40} fontSize="20" fontWeight="600" fill="#16191D" fontFamily="var(--mono)" textAnchor="middle">
              0
            </text>
            <text x={mx - 4} y={my + 40} fontSize="20" fontWeight="600" fill="#16191D" fontFamily="var(--mono)" textAnchor="middle">
              {scaleMax}
            </text>
            <g className="needle" style={{ transform: `rotate(${deg(valueFrac)}deg)` }}>
              <path d={`M${C} ${C}V${C - 128}`} stroke="#16191D" strokeWidth="20" strokeLinecap="round" />
            </g>
            <circle cx={C} cy={C} r="44" fill="#16191D" />
          </svg>
        </div>
        <div className="meter-side">
        <div className="dial-readout" aria-live="polite">
          {state.kind === "loading" && <div className="skeleton price-skeleton" />}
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
        <div className="chips" role="group" aria-label="How long">
          {DURATIONS.map((d) => (
            <button key={d.minutes} type="button" className="chip chip-sm" aria-pressed={d.minutes === minutes} onClick={() => setMinutes(d.minutes)}>
              {d.label}
            </button>
          ))}
        </div>
        </div>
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
          offers.slice(0, 3).map((o) => {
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
          <span>Mint: within an example limit of {EXAMPLE_LIMIT} USDG per GPU hour</span>
        </div>
      )}
    </section>
  );
}
