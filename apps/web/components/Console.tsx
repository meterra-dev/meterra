"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

export interface ConsolePanel {
  id: string;
  label: string;
  content: ReactNode;
}

/**
 * One tabbed section in place of several long ones. Every panel stays in the page (hidden when inactive),
 * keeps its own anchor, and opens when a link points at it.
 */
export function Console({ panels, label }: { panels: ConsolePanel[]; label: string }) {
  const [active, setActive] = useState(panels[0]!.id);
  const root = useRef<HTMLElement>(null);
  const ids = panels.map((p) => p.id);

  const open = useCallback(
    (id: string, scroll: boolean) => {
      if (!ids.includes(id)) return false;
      setActive(id);
      if (scroll) {
        const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const go = (smooth: boolean) => root.current?.scrollIntoView({ block: "start", behavior: smooth && !reduce ? "smooth" : "auto" });
        requestAnimationFrame(() => go(true));
        // Arriving from another page, the router and the live prices above can still move the layout after this runs.
        // Re-align a couple of times, unless the person has started scrolling themselves.
        let moved = false;
        const stop = () => (moved = true);
        const events = ["wheel", "touchstart", "keydown", "mousedown"] as const;
        events.forEach((e) => window.addEventListener(e, stop, { once: true, passive: true }));
        [600, 1200].forEach((ms, i, all) =>
          setTimeout(() => {
            const el = root.current;
            if (!el) return;
            const off = el.getBoundingClientRect().top - (parseFloat(getComputedStyle(el).scrollMarginTop) || 0);
            if (!moved && Math.abs(off) > 4) go(false);
            if (i === all.length - 1) events.forEach((e) => window.removeEventListener(e, stop));
          }, ms),
        );
      }
      return true;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ids.join("|")],
  );

  useEffect(() => {
    const fromHash = () => open(decodeURIComponent(window.location.hash.slice(1)), true);
    fromHash();
    window.addEventListener("hashchange", fromHash);
    // Catch in-page links before the router does: the router would push the hash without opening the tab,
    // and a link to the hash already in the address bar fires no hashchange at all.
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (!a) return;
      const url = new URL((a as HTMLAnchorElement).href, window.location.href);
      if (url.pathname !== window.location.pathname || !url.hash) return;
      if (open(decodeURIComponent(url.hash.slice(1)), true)) {
        e.preventDefault();
        history.replaceState(null, "", url.hash);
      }
    };
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("hashchange", fromHash);
      document.removeEventListener("click", onClick, true);
    };
  }, [open]);

  const select = (id: string, focus = false) => {
    setActive(id);
    history.replaceState(null, "", `#${id}`);
    if (focus) document.getElementById(`tab-${id}`)?.focus();
  };

  return (
    <section className="console" ref={root} aria-label={label} style={{ scrollMarginTop: 8 }}>
      <div className="wrap">
        <div className="console-tabs" role="tablist" aria-label={label}>
          {panels.map((p) => (
            <button
              key={p.id}
              id={`tab-${p.id}`}
              type="button"
              role="tab"
              className="console-tab"
              aria-selected={p.id === active}
              aria-controls={p.id}
              tabIndex={p.id === active ? 0 : -1}
              onClick={() => select(p.id)}
              onKeyDown={(e) => {
                const i = ids.indexOf(active);
                let next: string | undefined;
                if (e.key === "ArrowRight") next = ids[(i + 1) % ids.length];
                else if (e.key === "ArrowLeft") next = ids[(i + ids.length - 1) % ids.length];
                else if (e.key === "Home") next = ids[0];
                else if (e.key === "End") next = ids[ids.length - 1];
                if (!next) return;
                e.preventDefault();
                select(next, true);
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
        {panels.map((p) => (
          <div
            key={p.id}
            id={p.id}
            role="tabpanel"
            className="console-panel"
            aria-labelledby={`tab-${p.id}`}
            hidden={p.id !== active}
            tabIndex={0}
          >
            {p.content}
          </div>
        ))}
      </div>
    </section>
  );
}
