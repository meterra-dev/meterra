import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { LiveWatcher } from "@/components/LiveWatcher";
import { Receipt } from "@/components/Receipt";
import { ConnectLine } from "@/components/ConnectLine";
import { Arrow } from "@/components/Arrow";
import { PRIMARY_CTA } from "@/lib/site";

export const metadata: Metadata = { alternates: { canonical: "/" } };

/** The example limits, read like an instrument panel. */
const LIMITS: { label: string; value: string; unit: string }[] = [
  { label: "Highest price", value: "4.00", unit: "USDG per GPU hour" },
  { label: "Per job", value: "50.00", unit: "USDG" },
  { label: "Per day", value: "100.00", unit: "USDG, resets at your midnight" },
  { label: "At once", value: "3", unit: "jobs per agent" },
  { label: "Agent allowance", value: "200.00", unit: "USDG in total" },
];

const MARKETS = [
  {
    name: "TensorGrid",
    rows: [
      ["Billing", "Per second, from when the machine is ready"],
      ["What you get", "A GPU machine over SSH, or pay-per-output models"],
      ["Refunds", "Unused time as TensorGrid credit. Full refund if not ready in 25 minutes"],
      ["How the vault pays", "Tops up credits, signs in with the vault"],
    ],
  },
  {
    name: "Latens",
    rows: [
      ["Billing", "Whole hours, paid before it starts"],
      ["What you get", "A GPU machine over SSH, or a container"],
      ["Refunds", "Full refund if not ready in 30 minutes"],
      ["How the vault pays", "Pays the quoted treasury address"],
    ],
  },
  {
    name: "idlex",
    rows: [
      ["Billing", "Per job, after the result is checked"],
      ["What you get", "AI jobs run through the idlex API"],
      ["Refunds", "Failed or disputed jobs are never charged"],
      ["How the vault pays", "Through the agent's payment wallet, once you approve it"],
    ],
  },
] as const;

export default function Home() {
  return (
    <>
      <SiteHeader />
      <main id="main">
        <section className="opening" aria-labelledby="opening-title">
          <div className="frame opening-stack">
            <div className="opening-words">
              <h1 id="opening-title">Onchain spending vaults for AI compute</h1>
              <p>
                Set hard limits, plug in automatic backup credit, and let your agents pay for live compute on TensorGrid, Latens,
                and idlex without running dry or overspending.
              </p>
            </div>
            <div className="opening-actions">
              <Link className="pill pill-mint" href={PRIMARY_CTA.href}>
                {PRIMARY_CTA.label}
              </Link>
              <Link className="go-link" href="/docs">
                Read the docs <Arrow />
              </Link>
            </div>
            <LiveWatcher />
          </div>
        </section>

        <div className="ticks" aria-hidden="true" />

        <section className="band band-mint limits" id="limits" aria-labelledby="limits-title">
          <div className="frame">
            <div className="limits-head">
              <h2 id="limits-title">What can an agent spend? Exactly what you allow.</h2>
              <p>Your vault enforces every limit onchain, whether a job draws from your balance or an attached backup credit line.</p>
            </div>
            <dl className="instrument" aria-label="Example vault limits">
              {LIMITS.map((l) => (
                <div key={l.label} className="instrument-cell">
                  <dt>{l.label}</dt>
                  <dd>
                    <span className="instrument-value">{l.value}</span>
                    <span className="instrument-unit">{l.unit}</span>
                  </dd>
                </div>
              ))}
            </dl>
            <p className="limits-foot">
              <span className="stamp">Example</span>
              <span>Freeze stops all new spending in one transaction.</span>
              <span>Backup credit is live: attach Morpho, Longbow, or Priors so jobs never stall when your balance runs low.</span>
            </p>
          </div>
        </section>

        <section className="band band-paper receipt-band" id="how-it-works" aria-labelledby="receipt-title">
          <div className="frame receipt-layout">
            <div className="receipt-words">
              <h2 id="receipt-title">Every job prints a receipt</h2>
              <p>
                The vault pays as compute is delivered, returns unused funds when a job closes, repays backup credit automatically
                from spare balance, and writes each receipt&apos;s hash onchain.
              </p>
            </div>
            <Receipt />
          </div>
        </section>

        <section className="band markets-band" id="marketplaces" aria-labelledby="markets-title">
          <div className="frame">
            <div className="markets-head">
              <h2 id="markets-title">Three marketplaces, compared before anything is paid</h2>
              <p className="markets-note">
                <span className="swatch" aria-hidden="true" />
                All three quote live prices.
              </p>
            </div>
            <div className="markets">
              {MARKETS.map((m) => (
                <article key={m.name} className="market-col" aria-labelledby={`market-${m.name}`}>
                  <h3 id={`market-${m.name}`}>{m.name}</h3>
                  <dl>
                    {m.rows.map(([k, v]) => (
                      <div key={k}>
                        <dt>{k}</dt>
                        <dd>{v}</dd>
                      </div>
                    ))}
                  </dl>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="band band-mint plug" id="connect" aria-labelledby="connect-title">
          <div className="frame">
            <h2 id="connect-title">Plug your agent into the vault.</h2>
            <ConnectLine command="curl -fsSL https://www.meterra.site/install.sh | sh" />
            <p className="plug-note">
              One command on the agent&apos;s computer, no Node.js needed. It connects Claude Code, Cursor, Codex and other agent
              apps by itself, and the agent&apos;s key never leaves that computer.{" "}
              <Link href="/docs#connect">
                Windows and other setups <Arrow />
              </Link>
            </p>
          </div>
        </section>

        <section className="band closing" id="pricing" aria-labelledby="pricing-title">
          <div className="frame closing-stack">
            <h2 id="pricing-title" className="closing-fee">
              <span className="offscreen">Pricing: </span>1%
            </h2>
            <p>
              Of the compute actually delivered, taken when a job settles. Nothing on failed jobs, refunds or money sitting in your
              vault.
            </p>
            <div className="opening-actions">
              <Link className="pill pill-mint" href={PRIMARY_CTA.href}>
                {PRIMARY_CTA.label}
              </Link>
              <Link className="go-link" href="/docs">
                Read the docs <Arrow />
              </Link>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
