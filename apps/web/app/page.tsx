import Link from "next/link";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { LiveMeter } from "@/components/LiveMeter";
import { AgentSetup } from "@/components/AgentSetup";

const STEPS = [
  { title: "Quote", text: "Offers from every marketplace, priced on one scale with each one's billing rule." },
  { title: "Check", text: "The request is checked against your limits before anything is signed." },
  { title: "Commit", text: "The vault sets the amount aside for this job. Nothing has left yet." },
  { title: "Pay", text: "The vault pays the marketplace's approved address, in steps where billing allows." },
  { title: "Run", text: "The rental starts and the agent gets SSH details or the job's output." },
  { title: "Stop", text: "Unused committed funds return to the vault the moment the job closes." },
  { title: "Settle", text: "Billed time is reconciled against what was observed, and the receipt hash goes on chain." },
];

export default function Home() {
  return (
    <>
      <SiteHeader />
      <main id="main">
        <section className="hero">
          <div className="wrap hero-grid">
            <div>
              <h1>Your agents buy the GPUs. You hold the budget.</h1>
              <p className="lede">
                Meterra lets AI agents rent compute on TensorGrid, Latens and idlex through one connection. Every payment comes
                from a USDG vault on Robinhood Chain that only you can change, so an agent spends what you allow and nothing more.
              </p>
              <div className="actions">
                <Link className="btn btn-flare" href="/app">
                  Open dashboard
                </Link>
                <Link className="btn" href="#connect">
                  Connect an agent
                </Link>
              </div>
              <p className="fineprint">
                Public preview. The vault contracts are open source and covered by unit, fuzz and invariant tests, with no
                independent audit yet. Marketplace connections quote live prices and have not yet completed a paid run through
                Meterra.
              </p>
            </div>
            <LiveMeter />
          </div>
        </section>

        <section className="section" id="limits" aria-labelledby="limits-title">
          <div className="wrap split">
            <div>
              <h2 id="limits-title">You set the limits. The vault enforces them.</h2>
              <p className="intro">
                Limits live in the vault contract, where no agent and no Meterra server can change them. A purchase that breaks
                one is refused before any money moves.
              </p>
              <ul className="prose-list">
                <li>
                  <strong>An agent cannot raise its own allowance</strong> or any other limit.
                </li>
                <li>
                  <strong>An agent cannot withdraw,</strong> and can only pay addresses you approved for a marketplace.
                </li>
                <li>
                  <strong>New payment addresses wait a day</strong> before they can be paid, so a mistake has time to surface.
                </li>
                <li>
                  <strong>Freezing stops new jobs and payments at once.</strong> Closing jobs and withdrawing still work.
                </li>
              </ul>
            </div>
            <div className="ledger" aria-label="Example vault policy">
              <h3>Example vault policy</h3>
              <p className="sub">What an owner might set for one research agent</p>
              <dl>
                <div className="row">
                  <dt>Highest hourly price</dt>
                  <dd>4.00 USDG</dd>
                </div>
                <div className="row">
                  <dt>Most per job</dt>
                  <dd>50.00 USDG</dd>
                </div>
                <div className="row">
                  <dt>Daily limit</dt>
                  <dd>120.00 USDG</dd>
                </div>
                <div className="row">
                  <dt>Jobs at once</dt>
                  <dd>3</dd>
                </div>
                <div className="row">
                  <dt>GPUs</dt>
                  <dd>H100, A100</dd>
                </div>
                <div className="row">
                  <dt>Marketplaces</dt>
                  <dd>TensorGrid, Latens</dd>
                </div>
              </dl>
              <div className="freeze">
                <span>Emergency freeze</span>
                <span>Takes effect in the next block</span>
              </div>
            </div>
          </div>
        </section>

        <section className="section" id="how-it-works" aria-labelledby="how-title">
          <div className="wrap">
            <h2 id="how-title">What happens when an agent buys compute</h2>
            <p className="intro">Every purchase follows the same path, and each step is recorded so you can see where it stopped and why.</p>
            <ol className="steps">
              {STEPS.map((s, i) => (
                <li key={s.title} className={i === STEPS.length - 1 ? "settles" : undefined}>
                  <h3>{s.title}</h3>
                  <p>{s.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="section" id="marketplaces" aria-labelledby="markets-title">
          <div className="wrap">
            <h2 id="markets-title">Three marketplaces, one way to buy</h2>
            <p className="intro">
              Each marketplace bills and refunds differently. Meterra shows those differences before an agent commits, and says
              plainly what has not been verified yet.
            </p>
            <div className="table-scroll" role="region" aria-label="Marketplace comparison" tabIndex={0}>
              <table className="compare">
                <thead>
                  <tr>
                    <td />
                    <th scope="col">TensorGrid</th>
                    <th scope="col">Latens</th>
                    <th scope="col">idlex</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">Billing</th>
                    <td>Per second, from when the machine is ready</td>
                    <td>Whole hours, paid before it starts</td>
                    <td>Per job, after the result is checked</td>
                  </tr>
                  <tr>
                    <th scope="row">What you get</th>
                    <td>A GPU machine over SSH, or pay-per-output models</td>
                    <td>A GPU machine over SSH, or a container</td>
                    <td>AI jobs run through the idlex API</td>
                  </tr>
                  <tr>
                    <th scope="row">Refunds</th>
                    <td>Unused time as TensorGrid credit. Full refund if not ready in 25 minutes</td>
                    <td>Full refund if not ready in 30 minutes</td>
                    <td>Failed or disputed jobs are never charged</td>
                  </tr>
                  <tr>
                    <th scope="row">How the vault pays</th>
                    <td>Tops up credits, signs in with the vault</td>
                    <td>Pays the quoted treasury address</td>
                    <td>Through a payer wallet you approve</td>
                  </tr>
                  <tr>
                    <th scope="row">Status in Meterra</th>
                    <td>
                      <span className="tags">
                        <span className="tag good">Live quotes</span>
                        <span className="tag open">First paid run pending</span>
                      </span>
                    </td>
                    <td>
                      <span className="tags">
                        <span className="tag good">Live quotes</span>
                        <span className="tag open">First paid run pending</span>
                      </span>
                    </td>
                    <td>
                      <span className="tags">
                        <span className="tag good">Live quotes</span>
                        <span className="tag open">First paid run pending</span>
                      </span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <section className="section" id="connect" aria-labelledby="connect-title">
          <div className="wrap">
            <h2 id="connect-title">Connect an agent with one command</h2>
            <p className="intro">
              Meterra runs as an MCP server next to your agent, so the agent&apos;s key never leaves its machine. Seven tools
              cover a whole purchase: gpu_quote, gpu_rent, run_job, gpu_status, gpu_stop, receipts and vault.
            </p>
            <AgentSetup />
            <p className="code-note">
              The agent key only pays network fees, so it needs a little ETH on Robinhood Chain. You add it to your vault from the
              dashboard and give it an allowance. <Link href="/docs#connect">Full setup guide</Link>
            </p>
          </div>
        </section>

        <section className="section" id="pricing" aria-labelledby="pricing-title">
          <div className="wrap split">
            <div>
              <h2 id="pricing-title" className="sr">
                Pricing
              </h2>
              <p className="fee" aria-hidden="true">
                1%
              </p>
              <p className="fee-label">Of compute actually delivered, taken when a job settles. The contract caps it at 1%.</p>
            </div>
            <div>
              <ul className="prose-list" style={{ marginTop: 0 }}>
                <li>
                  <strong>Never charged</strong> on failed jobs, refunded compute, rental time that was not delivered, or money
                  sitting in your vault.
                </li>
                <li>
                  <strong>Shown before the agent commits,</strong> next to the marketplace&apos;s own price.
                </li>
                <li>
                  <strong>No token needed.</strong> USDG is the only currency you need to use Meterra.
                </li>
                <li>
                  <strong>Marketplace prices are theirs.</strong> Meterra adds nothing to the quote itself.
                </li>
              </ul>
              <div className="actions" style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 32 }}>
                <Link className="btn btn-flare" href="/app">
                  Open dashboard
                </Link>
                <Link className="btn" href="/docs">
                  Read the docs
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
