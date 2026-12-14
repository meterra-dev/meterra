import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { LiveWatcher } from "@/components/LiveWatcher";
import { Receipt } from "@/components/Receipt";
import { AgentSetup } from "@/components/AgentSetup";
import { PRIMARY_CTA } from "@/lib/site";

export const metadata: Metadata = { alternates: { canonical: "/" } };

const POLICY: [string, string][] = [
  ["Highest hourly price", "4.00 USDG"],
  ["Most per job", "50.00 USDG"],
  ["Daily limit", "120.00 USDG"],
  ["Jobs at once", "3"],
  ["GPUs", "H100, A100"],
  ["Marketplaces", "TensorGrid, Latens"],
  ["New payment address", "Waits 24 hours"],
];

const MARKETS = [
  {
    name: "TensorGrid",
    rows: {
      Billing: "Per second, from when the machine is ready",
      "What you get": "A GPU machine over SSH, or pay-per-output models",
      Refunds: "Unused time as TensorGrid credit. Full refund if not ready in 25 minutes",
      "How the vault pays": "Tops up credits, signs in with the vault",
    },
  },
  {
    name: "Latens",
    rows: {
      Billing: "Whole hours, paid before it starts",
      "What you get": "A GPU machine over SSH, or a container",
      Refunds: "Full refund if not ready in 30 minutes",
      "How the vault pays": "Pays the quoted treasury address",
    },
  },
  {
    name: "idlex",
    rows: {
      Billing: "Per job, after the result is checked",
      "What you get": "AI jobs run through the idlex API",
      Refunds: "Failed or disputed jobs are never charged",
      "How the vault pays": "Through a payer wallet you approve",
    },
  },
] as const;
const ROWS = Object.keys(MARKETS[0].rows) as (keyof (typeof MARKETS)[number]["rows"])[];

function Ticks() {
  return <div className="ticks" aria-hidden="true" />;
}

export default function Home() {
  return (
    <>
      <SiteHeader />
      <main id="main">
        <section className="hero" aria-labelledby="hero-title">
          <div className="wrap hero-grid">
            <div className="hero-title">
              <h1 id="hero-title">GPU budgets your agents can&rsquo;t break</h1>
              <p className="lede">Agents rent compute on TensorGrid, Latens and idlex, paid from a capped USDG vault you control.</p>
            </div>
            <LiveWatcher />
            <div className="hero-cta">
              <Link className="btn btn-primary" href={PRIMARY_CTA.href}>
                {PRIMARY_CTA.label}
              </Link>
              <Link className="text-link" href="/docs">
                Read the docs
              </Link>
            </div>
          </div>
        </section>

        <Ticks />

        <section className="band" id="how-it-works" aria-labelledby="receipt-title">
          <div className="wrap split">
            <div className="band-text">
              <h2 id="receipt-title">Every job prints a receipt</h2>
              <p>
                The vault pays while compute is delivered and takes back what is left. When the job settles, the receipt&apos;s
                hash is written on chain.
              </p>
            </div>
            <Receipt />
          </div>
        </section>

        <Ticks />

        <section className="band" id="limits" aria-labelledby="limits-title">
          <div className="wrap split flip">
            <div className="band-text">
              <h2 id="limits-title">What can an agent spend? Exactly what you set.</h2>
              <p>The vault is capped: agents spend only what you deposit, inside rules that only your wallet can change.</p>
              <p className="next">Coming next: fund a vault from a Priors or Longbow credit line instead of a deposit.</p>
            </div>
            <div className="plate" role="group" aria-labelledby="plate-title">
              <div className="plate-head">
                <h3 id="plate-title">Vault policy</h3>
                <span className="badge">Example</span>
              </div>
              <dl>
                {POLICY.map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              <p className="plate-foot">Freeze stops all new spending in one transaction. Owner only.</p>
            </div>
          </div>
        </section>

        <Ticks />

        <section className="band" id="marketplaces" aria-labelledby="markets-title">
          <div className="wrap">
            <div className="band-text">
              <h2 id="markets-title">Three marketplaces, compared before anything is paid</h2>
              <p className="note">
                <span className="swatch hollow" aria-hidden="true" />
                All three quote live prices. None has completed a paid run through Meterra yet.
              </p>
            </div>
            <div className="compare-wrap">
              <table className="compare">
                <thead>
                  <tr>
                    <td />
                    {MARKETS.map((m) => (
                      <th key={m.name} scope="col">
                        {m.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {ROWS.map((r) => (
                    <tr key={r}>
                      <th scope="row">{r}</th>
                      {MARKETS.map((m) => (
                        <td key={m.name}>{m.rows[r]}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="market-cards">
              {MARKETS.map((m) => (
                <article key={m.name} className="market-card" aria-label={m.name}>
                  <h3>{m.name}</h3>
                  <dl>
                    {ROWS.map((r) => (
                      <div key={r}>
                        <dt>{r}</dt>
                        <dd>{m.rows[r]}</dd>
                      </div>
                    ))}
                  </dl>
                </article>
              ))}
            </div>
          </div>
        </section>

        <Ticks />

        <section className="band" id="connect" aria-labelledby="connect-title">
          <div className="wrap">
            <div className="band-text">
              <h2 id="connect-title">Add it to your agent with one command</h2>
              <p>
                Meterra runs next to the agent, so the agent&apos;s key never leaves its machine.{" "}
                <Link href="/docs#connect">Setup guide</Link>
              </p>
            </div>
            <AgentSetup />
          </div>
        </section>

        <Ticks />

        <section className="band pricing" id="pricing" aria-labelledby="pricing-title">
          <div className="wrap">
            <h2 id="pricing-title" className="fee">
              <span className="sr">Pricing: </span>1%
            </h2>
            <p className="fee-text">
              Of the compute actually delivered, taken when a job settles. Nothing on failed jobs, refunds or money sitting in your
              vault.
            </p>
            <div className="pricing-cta">
              <Link className="btn btn-primary" href={PRIMARY_CTA.href}>
                {PRIMARY_CTA.label}
              </Link>
              <Link className="text-link" href="/docs">
                Read the docs
              </Link>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
