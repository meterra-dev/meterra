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
              <h1 id="opening-title">GPU budgets your agents can&rsquo;t break</h1>
              <p>Agents rent compute on TensorGrid, Latens and idlex, paid from a capped USDG vault you control.</p>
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
              <h2 id="limits-title">What can an agent spend? Exactly what you set.</h2>
              <p>The vault is capped: agents spend only what you deposit, inside rules only your wallet can change.</p>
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
              <span>Coming next: fund a vault from a Priors or Longbow credit line.</span>
            </p>
          </div>
        </section>

        <section className="band band-paper receipt-band" id="how-it-works" aria-labelledby="receipt-title">
          <div className="frame receipt-layout">
            <div className="receipt-words">
              <h2 id="receipt-title">Every job prints a receipt</h2>
              <p>
                The vault pays while compute is delivered and takes back what is left. When the job settles, the receipt&apos;s
                hash is written on chain.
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
