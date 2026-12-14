"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Watcher } from "./Watcher";

const GPUS = ["H100", "A100", "H200", "L40S", "RTX 4090"] as const;
const NAMES: Record<string, string> = { tensorgrid: "TensorGrid", latens: "Latens", idlex: "idlex" };
/** The limit drawn on both eyes. It matches the example vault further down the page. */
export const EXAMPLE_LIMIT = 4;
const REFRESH_MS = 30_000;

interface ApiOffer {
  offer_id: string;
  marketplace: string;
  gpu: string;
  gpu_count: number;
  per_gpu_hour_usdg: string;
  billing: string;
  rentable: boolean;
  location: string | null;
  provider: string | null;
}
interface ApiResult {
  offers: ApiOffer[];
  sources: { marketplace: string; ok: boolean; count: number; error: string | null }[];
}

type State = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; data: ApiResult };

const usd = (n: number) => n.toFixed(2);

function niceMax(v: number): number {
  const steps = [1, 2, 4, 5, 6, 8, 10, 15, 20, 30, 40, 50, 80, 100];
  return steps.find((s) => s >= v) ?? Math.ceil(v / 50) * 50;
}

/** "vast" + "Washington, US, US" becomes "vast, Washington, US". */
function place(...parts: (string | null)[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const piece of parts.join(",").split(",")) {
    const t = piece.trim();
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      out.push(t);
    }
  }
  return out.join(", ");
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Renders two grid items for the hero: the Watcher with its readout, and the short list of offers. */
export function LiveWatcher() {
  const [gpu, setGpu] = useState<(typeof GPUS)[number]>("H100");
  const [state, setState] = useState<State>({ kind: "loading" });
  const request = useRef(0);

  const load = useCallback(
    async (quiet: boolean) => {
      const id = ++request.current;
      if (!quiet) setState({ kind: "loading" });
      try {
        const res = await fetch(`/api/v1/offers?gpu=${encodeURIComponent(gpu)}&duration_minutes=60&limit=20&rentable_only=true`);
        const body = await res.json();
        if (id !== request.current) return;
        if (!res.ok) throw new Error(body?.error ?? `The offers service answered ${res.status}`);
        const data = body as ApiResult;
        if (data.sources.length > 0 && data.sources.every((s) => !s.ok)) throw new Error("None of the marketplaces answered just now.");
        setState({ kind: "ready", data });
      } catch (error) {
        if (id !== request.current) return;
        // A failed background refresh keeps the last good prices on screen.
        if (quiet) return;
        setState({ kind: "error", message: (error as Error).message || "Could not reach the offers service." });
      }
    },
    [gpu],
  );

  useEffect(() => {
    void load(false);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load(true);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const offers = useMemo(
    () =>
      state.kind === "ready"
        ? state.data.offers
            .filter((o) => o.rentable && Number(o.per_gpu_hour_usdg) > 0)
            .sort((a, b) => Number(a.per_gpu_hour_usdg) - Number(b.per_gpu_hour_usdg))
        : [],
    [state],
  );
  const prices = offers.map((o) => Number(o.per_gpu_hour_usdg));
  const best = offers[0];
  const cheapest = prices.length ? prices[0]! : null;
  const typical = prices.length ? median(prices.slice(0, 10)) : null;
  const scale = niceMax(Math.max(EXAMPLE_LIMIT * 1.5, (typical ?? 0) * 1.15, (cheapest ?? 0) * 1.15));
  const needles: [number, number] = cheapest === null || typical === null ? [0, 0] : [cheapest / scale, typical / scale];
  const within = cheapest !== null && cheapest <= EXAMPLE_LIMIT;

  return (
    <>
      <div className="hero-visual">
        <Watcher
          className="watcher"
          needles={needles}
          limit={EXAMPLE_LIMIT / scale}
          label={
            cheapest !== null && typical !== null
              ? `Left eye: cheapest ${gpu} at ${usd(cheapest)} USDG per GPU hour. Right eye: typical price ${usd(typical)}. Scale 0 to ${scale}.`
              : "The Meterra watcher, waiting for prices"
          }
        />
        <div className="readout" aria-live="polite">
          {state.kind === "loading" && (
            <>
              <div className="skeleton price-skeleton" />
              <div className="skeleton" style={{ height: 14, width: 220, marginTop: 12 }} />
            </>
          )}
          {state.kind === "ready" && cheapest !== null && best && (
            <>
              <p className="price num">
                {usd(cheapest)}
                <span> USDG per GPU hour</span>
              </p>
              <p className="readout-note">
                Cheapest {gpu} you can rent now, on {NAMES[best.marketplace]}. Typical {usd(typical!)}.
              </p>
            </>
          )}
          {state.kind === "ready" && cheapest === null && <p className="readout-note">No {gpu} can be rented right now. Try another GPU.</p>}
          {state.kind === "error" && (
            <div role="alert">
              <p className="readout-note">{state.message}</p>
              <button type="button" className="text-link" onClick={() => void load(false)}>
                Try again
              </button>
            </div>
          )}
        </div>
        <div className="gpu-picker" role="group" aria-label="GPU model">
          {GPUS.map((g) => (
            <button key={g} type="button" aria-pressed={g === gpu} onClick={() => setGpu(g)}>
              {g}
            </button>
          ))}
        </div>
      </div>

      <div className="hero-offers">
        <p className="key">
          <span className={within ? "swatch" : "swatch hollow"} aria-hidden="true" />
          <span>
            {cheapest === null ? "Your limit" : within ? "Within your limit" : "Above your limit"}
            <span className="muted"> of {usd(EXAMPLE_LIMIT)} per GPU hour</span>
          </span>
        </p>
        <ul className="offers" aria-busy={state.kind === "loading"}>
          {state.kind === "loading" &&
            [0, 1, 2].map((i) => (
              <li key={i}>
                <div className="skeleton" style={{ height: 16, width: "55%" }} />
                <div className="skeleton" style={{ height: 16, width: 48 }} />
              </li>
            ))}
          {state.kind === "ready" &&
            offers.slice(0, 3).map((o) => (
              <li key={o.offer_id}>
                <span>
                  <strong>{NAMES[o.marketplace]}</strong> {o.gpu_count > 1 ? `${o.gpu_count} x ${o.gpu}` : o.gpu}
                  <small>
                    {place(o.provider, o.location) || "Location not stated"}, billed {o.billing === "per_hour" ? "by the hour" : "by the second"}
                  </small>
                </span>
                <span className="num">{usd(Number(o.per_gpu_hour_usdg))}</span>
              </li>
            ))}
        </ul>
        {state.kind === "ready" && (
          <p className="sources">
            {state.data.sources.map((s) => (
              <span key={s.marketplace} title={s.error ?? undefined}>
                <span className={s.ok ? "swatch" : "swatch hollow"} aria-hidden="true" />
                {NAMES[s.marketplace]} {s.ok ? "live" : "not answering"}
              </span>
            ))}
          </p>
        )}
      </div>
    </>
  );
}
