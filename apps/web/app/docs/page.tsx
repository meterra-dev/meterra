import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { SETUPS } from "@/lib/setups";
import { FACTORY, NETWORK, SITE } from "@/lib/site";

export const metadata: Metadata = { alternates: { canonical: "/docs" },
  title: "Docs",
  description: "Set up a Meterra vault, connect an agent, and use the seven tools to buy GPU compute within your limits.",
};

const SECTIONS = [
  ["overview", "Overview"],
  ["vault", "Set up a vault"],
  ["connect", "Connect an agent"],
  ["tools", "The seven tools"],
  ["api", "HTTP API"],
  ["marketplaces", "Marketplaces"],
  ["money", "How money moves"],
  ["receipts", "Receipts"],
  ["security", "Security model"],
  ["contracts", "Contracts"],
  ["faq", "Questions"],
] as const;

const TOOLS = [
  ["gpu_quote", "Compare offers across marketplaces, with an estimated total for a duration and whether your policy allows each one.", "No", "gpu, max_hourly_usdg, min_vram_gb, gpu_count, marketplaces, duration_minutes, rentable_only, limit, vault"],
  ["gpu_rent", "Check policy, commit funds in the vault, pay the marketplace's approved address and start a rental.", "Yes", "offer_id, duration_minutes, ssh_public_key, docker_image, max_total_usdg"],
  ["run_job", "Run one image, text or embeddings job on a per-job marketplace, never above the price you set.", "Yes", "marketplace, kind, model, prompt, texts, params, max_price_usdg"],
  ["gpu_status", "State of a rental or job: SSH details, time billed, output, and the vault's on-chain record.", "No", "transaction_id"],
  ["gpu_stop", "Stop a rental, reconcile billed against observed time, write the receipt and close the vault job.", "Yes", "transaction_id, agent_seconds"],
  ["receipts", "Receipts for past purchases and whether each matches the hash recorded on chain.", "No", "transaction_id, vault, job_id, limit"],
  ["vault", "Balance, committed funds, limits, what is left today, approvals, and what this agent can spend now.", "No", "vault, agent"],
];

export default function Docs() {
  return (
    <>
      <SiteHeader />
      <main id="main" className="frame handbook">
        <nav className="handbook-index" aria-label="On this page">
          <ol>
            {SECTIONS.map(([id, label]) => (
              <li key={id}>
                <a href={`#${id}`}>{label}</a>
              </li>
            ))}
          </ol>
        </nav>

        <article className="handbook-text">
          <h1>Meterra docs</h1>
          <p className="handbook-date">For version 0.1, the public preview.</p>

          <h2 id="overview">Overview</h2>
          <p>
            Meterra lets an AI agent buy GPU compute on TensorGrid, Latens and idlex without holding your money. You keep USDG in
            a vault contract on Robinhood Chain and set its limits. The agent connects through an MCP server that runs on its own
            machine, asks for quotes, and buys within those limits. The vault refuses anything outside them.
          </p>
          <p>Three parts work together:</p>
          <ul>
            <li>
              <strong>The vault</strong>, a capped contract you own. It holds the budget, enforces every limit, and pays only addresses
              you approved. Agents can never spend more than it holds.
            </li>
            <li>
              <strong>The agent tools</strong>, the <code>meterra</code> npm package. It runs next to the agent with the agent&apos;s
              own key, talks to the marketplaces, and asks the vault to commit and pay.
            </li>
            <li>
              <strong>The dashboard</strong>, where you fund the vault, set limits, add agents, watch spending and freeze everything if
              you need to.
            </li>
          </ul>

          <h2 id="vault">Set up a vault</h2>
          <ol>
            <li>
              <strong>Connect a wallet</strong> on Robinhood Chain in the <Link href="/app">dashboard</Link>. That wallet becomes the
              vault&apos;s owner.
            </li>
            <li>
              <strong>Create the vault.</strong> The factory deploys a vault that only your wallet controls.
            </li>
            <li>
              <strong>Deposit USDG.</strong> Version 0.1 is owner-funded only: no credit or lending is involved. Funding a vault from a
              Priors or Longbow credit line is planned for a later version.
            </li>
            <li>
              <strong>Check the limits.</strong> A new vault starts with 4.00 USDG per GPU hour, 50 per job, 100 a day and 3 jobs at
              once per agent, with every marketplace and GPU model allowed. Change any of them on the Controls tab. The price limit
              is per GPU, so a machine with 8 GPUs may cost up to 8 times it, and the daily limit starts over at midnight in your
              time zone.
            </li>
            <li>
              <strong>Create the agent.</strong> On the Agents tab, Create agent makes a new wallet for the agent in your browser, adds
              it to the vault with an allowance (the most it may commit in total before you top it up) and sends it a little ETH for
              network fees. You get one command, with the vault and the agent&apos;s key filled in, to paste into your agent app.
            </li>
            <li>
              <strong>Approve payment addresses when asked.</strong> Agents can only pay addresses you approve. The first time an
              agent uses a marketplace, it sends you a link that opens the dashboard on that address with what it is; one
              confirmation approves it. New addresses can be paid at once. If you want time to catch a mistake, set a waiting period
              on the Controls tab.
            </li>
            <li>
              <strong>Watch and freeze.</strong> The dashboard shows balances, open jobs and receipts. Freezing stops new jobs and
              payments at once; closing jobs and withdrawing keep working.
            </li>
          </ol>
          <div className="aside-note">
            <p style={{ marginTop: 0 }}>
              <strong>Where payment addresses come from.</strong> TensorGrid&apos;s is the credit deposit address of the
              vault&apos;s TensorGrid account, which the agent signs in to by itself. Latens names its treasury address in each
              quote. For idlex it is the agent&apos;s own payment wallet. <code>npx -y meterra doctor</code> lists the ones the agent
              knows about and gives one link to approve them all.
            </p>
          </div>

          <h2 id="connect">Connect an agent</h2>
          <p>
            You need Node.js 20 or newer on the agent&apos;s machine. Create the agent from the <Link href="/app">dashboard</Link> and
            paste the command it gives you; the commands below show the same thing with placeholders. Everything else sets itself up
            on first use: the TensorGrid sign-in, an SSH key for rented machines (your own from <code>~/.ssh</code> if you have one)
            and the agent&apos;s payment wallet. Using a wallet you already have instead? Send it a little ETH on Robinhood Chain for
            network fees and add its address on the Agents tab.
          </p>
          <div className="handbook-scroll">
            <table>
              <thead>
                <tr>
                  <th>Setting</th>
                  <th>What it is</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><code>METERRA_VAULT</code></td>
                  <td>Your vault address. Required to spend.</td>
                </tr>
                <tr>
                  <td><code>METERRA_AGENT_KEY</code></td>
                  <td>The agent wallet&apos;s private key. Required to spend. It never leaves the machine.</td>
                </tr>
                <tr>
                  <td><code>METERRA_SSH_PUBLIC_KEY</code></td>
                  <td>Optional SSH key for rented machines. Defaults to yours in <code>~/.ssh</code>, or one Meterra makes in <code>~/.meterra/ssh</code>.</td>
                </tr>
                <tr>
                  <td><code>METERRA_RPC_URL</code></td>
                  <td>Robinhood Chain RPC. Defaults to the public endpoint; use a provider key for heavy use.</td>
                </tr>
                <tr>
                  <td><code>METERRA_NETWORK</code></td>
                  <td>
                    <code>mainnet</code> (default) or <code>testnet</code>.
                  </td>
                </tr>
                <tr>
                  <td><code>TENSORGRID_API_KEY</code></td>
                  <td>Optional. Meterra signs the vault in to TensorGrid on first use and keeps the key on this machine.</td>
                </tr>
                <tr>
                  <td><code>METERRA_PAYER_KEY</code></td>
                  <td>Optional wallet for x402 payments, which a contract cannot sign. Defaults to one derived from the agent key. See Marketplaces.</td>
                </tr>
                <tr>
                  <td><code>IDLEX_API_KEY</code></td>
                  <td>Optional idlex builder key, for jobs paid from Compute Pass credits.</td>
                </tr>
              </tbody>
            </table>
          </div>
          {SETUPS.map((s) => (
            <div key={s.id}>
              <h3 id={`connect-${s.id}`}>{s.label}</h3>
              <pre>
                <code>{s.code}</code>
              </pre>
              <p>{s.note}</p>
            </div>
          ))}
          <h3 id="connect-check">Check the setup</h3>
          <pre>
            <code>{`METERRA_VAULT=0xYourVault METERRA_AGENT_KEY=0x... npx -y meterra doctor`}</code>
          </pre>
          <p>It checks the RPC, the agent&apos;s gas balance, the vault and its limits, and every marketplace connection.</p>

          <h2 id="tools">The seven tools</h2>
          <p>Every amount is a USDG decimal string, such as <code>&quot;2.5&quot;</code>. Errors come back with a stable <code>code</code> and a <code>hint</code> saying what to do next.</p>
          <div className="handbook-scroll">
            <table>
              <thead>
                <tr>
                  <th>Tool</th>
                  <th>What it does</th>
                  <th>Moves money</th>
                  <th>Inputs</th>
                </tr>
              </thead>
              <tbody>
                {TOOLS.map(([name, what, money, inputs]) => (
                  <tr key={name}>
                    <td><code>{name}</code></td>
                    <td>{what}</td>
                    <td>{money}</td>
                    <td style={{ fontSize: 14 }}>{inputs}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3>A typical session</h3>
          <ol>
            <li><code>vault</code>: learn the limits and what can be spent now.</li>
            <li><code>gpu_quote</code> with a GPU and duration: pick an offer marked within policy.</li>
            <li><code>gpu_rent</code> with its <code>offer_id</code>: get a transaction id.</li>
            <li><code>gpu_status</code>: get SSH details and watch the meter.</li>
            <li><code>gpu_stop</code> when done: unused funds return to the vault.</li>
            <li><code>receipts</code>: the reconciled record, checked against the chain.</li>
          </ol>
          <p>An agent can never raise its limits, add payment addresses or withdraw. When it needs more, it has to ask you.</p>

          <h2 id="api">HTTP API</h2>
          <p>
            Frameworks without MCP can run the same tools as a local API with <code>npx -y meterra serve</code>. It listens on{" "}
            <code>127.0.0.1:8402</code> only: <code>GET /v1/tools</code> lists the tools and <code>POST /v1/tools/&lt;name&gt;</code>{" "}
            runs one with a JSON body of its inputs. The MCP server and the API share one service, so they enforce identical rules.
          </p>
          <p>This site also serves a hosted, read-only API. It never moves money, since that needs the agent&apos;s key:</p>
          <div className="handbook-scroll">
            <table>
              <tbody>
                <tr>
                  <td><code>GET /api/v1/offers</code></td>
                  <td>Live offers. Query: gpu, max_hourly_usdg, duration_minutes, marketplaces, limit, vault.</td>
                </tr>
                <tr>
                  <td><code>GET /api/v1/vaults/&lt;address&gt;</code></td>
                  <td>A vault&apos;s balances, limits, approvals and agents.</td>
                </tr>
                <tr>
                  <td><code>GET /api/v1/vaults/&lt;address&gt;/jobs</code></td>
                  <td>A vault&apos;s jobs, newest first.</td>
                </tr>
                <tr>
                  <td><code>GET /api/v1/tools</code></td>
                  <td>The seven tools with JSON schemas.</td>
                </tr>
                <tr>
                  <td><code>POST /api/v1/tools/&lt;name&gt;</code></td>
                  <td>Runs a read-only tool.</td>
                </tr>
                <tr>
                  <td><code>GET /api/v1/health</code></td>
                  <td>Marketplace and chain health.</td>
                </tr>
                <tr>
                  <td><code>/mcp</code></td>
                  <td>The same read-only tools over MCP (Streamable HTTP).</td>
                </tr>
              </tbody>
            </table>
          </div>

          <h2 id="marketplaces">Marketplaces</h2>
          <p>
            Each connector reports what its marketplace supports and how sure Meterra is of it. The flows below follow each
            marketplace&apos;s published documentation and are tested against it.
          </p>
          <h3>TensorGrid</h3>
          <p>
            Live offers across many clouds, billed per second from when the machine is ready, at the cloud rate plus 10%. A vault
            pays from TensorGrid credits: Meterra signs the vault in with ERC-1271 to create a key with a daily cap, and tops up
            credits by paying TensorGrid&apos;s deposit address from the vault. Unused time comes back as TensorGrid credit, not
            USDG. One active rental per account. Approve TensorGrid&apos;s deposit address as a TensorGrid destination.
          </p>
          <h3>Latens</h3>
          <p>
            Normalized offers from Vast.ai, Runpod, Vultr and others. Rentals are in whole hours and paid in full first: the vault
            pays the treasury address in the quote, and Meterra gives Latens the transaction hash. Latens has not yet confirmed that
            it accepts a payment sent from a contract wallet. Approve the treasury address as a Latens destination.
          </p>
          <h3>idlex</h3>
          <p>
            Community GPUs that run AI jobs, charged only after the result is checked. Per-job payments use x402, which a contract
            cannot sign, so they go through the agent&apos;s payment wallet, derived from its key. The first idlex job sends you a
            link to approve that wallet for idlex. The vault pays the exact job price to it, and it pays idlex immediately. GPU bookings are not supported through a vault yet.
          </p>
          <div className="aside-note">
            <p style={{ marginTop: 0 }}>
              A payer wallet holds money outside the vault for a moment, so the vault&apos;s limits still bound each transfer to it,
              but anyone with that wallet&apos;s key could spend what is in it. Keep it empty between jobs; Meterra only sends it the
              exact price of the job about to run.
            </p>
          </div>

          <h2 id="money">How money moves</h2>
          <p>
            Every purchase is one vault job. Opening it commits the amount: the money stays in the vault but cannot be withdrawn or
            committed twice. Paying sends part or all of it to the job&apos;s approved address; where a marketplace bills
            incrementally, payments can follow the meter. Closing the job returns what was not paid to the available balance and the
            agent&apos;s allowance.
          </p>
          <p>
            Each purchase moves through these states: requested, quoted, within policy, funds committed, payment sent, running,
            finished, reconciling, then settled, refunded or disputed. A purchase can also fail or be cancelled. It is never marked
            settled just because a marketplace accepted the payment.
          </p>
          <p>
            Refunds arrive as ordinary transfers to the vault and raise its available balance. Refunds a marketplace keeps as its
            own credit are recorded on the receipt but stay with that marketplace.
          </p>
          <h3>Fees</h3>
          <p>
            Meterra charges 1% of the value of compute delivered, when a job settles. The contract caps the fee at 1% and only on
            what the job actually paid. Nothing is charged on failed jobs, refunds, undelivered time or idle balances.
          </p>
          <p>
            A closed job settles 6 hours after it closes. That leaves time for marketplace refunds to be recorded and for you to
            dispute the job from the dashboard; a disputed job is never charged a fee. Delivered value is worked out from the chain:
            what the job paid, minus recorded refunds, and for per-second billing no more than the time the agent reported at the
            job&apos;s hourly rate.
          </p>

          <h2 id="receipts">Receipts</h2>
          <p>
            When a job ends, Meterra compares what the marketplace billed with what the agent and the marketplace observed, and
            writes a receipt: amounts committed, paid and refunded, delivered time, the reconciliation result and the evidence it
            rests on. The receipt stays off chain; its hash is stored in the vault job, so anyone holding the receipt can check it
            is the one the vault recorded, without workload details going on chain.
          </p>
          <p>
            Reconciliation compares records. It does not prove a provider honest: it shows whether the sources agree, and flags
            billing for time nobody else observed, a different GPU than ordered, or low measured performance.
          </p>

          <h2 id="security">Security model</h2>
          <ul>
            <li>
              <strong>Enforced by the contract:</strong> every limit, the approved addresses and their waiting period, agent
              allowances, the freeze, and the fee cap. No server can bypass them.
            </li>
            <li>
              <strong>The agent key</strong> can open, pay and close its own jobs within limits, and approve sign-in messages for
              the vault. It cannot withdraw, change limits, approve addresses or vouch for token permits.
            </li>
            <li>
              <strong>Meterra&apos;s settler</strong> can only record a closed job&apos;s outcome and take at most 1% of what it
              delivered. The factory admin can change the settler and fee recipient, and the fee up to 1%, but has no access to any
              vault&apos;s funds or settings.
            </li>
            <li>
              <strong>If Meterra&apos;s servers go down,</strong> nothing is stuck: you can close any job and withdraw everything that
              is not committed straight from the contract.
            </li>
            <li>
              <strong>Audit status:</strong> the contracts have unit, fuzz and invariant tests but no independent audit yet. Use
              amounts you are prepared to risk during the preview.
            </li>
          </ul>

          <h2 id="contracts">Contracts</h2>
          <p>
            Network: Robinhood Chain {NETWORK === "mainnet" ? "mainnet (chain 4663)" : "testnet (chain 46630)"}. USDG:{" "}
            <code>0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168</code>.
          </p>
          <p>
            Factory: {FACTORY ? <code>{FACTORY}</code> : "not deployed yet. This page will show its address once it is."}
          </p>
          <p>
            Source, tests and the deploy script are in the{" "}
            <a href={`${SITE.github}/tree/main/contracts`} rel="noopener">
              contracts folder on GitHub
            </a>
            .
          </p>

          <h2 id="faq">Questions</h2>
          <h3>Do I need a Meterra token?</h3>
          <p>No. USDG is the only currency. A token is not part of version 0.1.</p>
          <h3>Can the agent spend more than I deposited?</h3>
          <p>
            No. The vault is capped: it can only commit what it holds and what your limits allow. Version 0.1 has no credit. Credit
            lines from Priors and Longbow are planned next, and they will still sit inside the same limits.
          </p>
          <h3>What happens if the agent disconnects during a rental?</h3>
          <p>
            The rental keeps running until its paid time ends. You can close the job from the dashboard at any time so the
            unpaid part returns to the vault, and stop the machine at the marketplace if you have its access.
          </p>
          <h3>Where do I report a problem?</h3>
          <p>
            Open an issue on <a href={SITE.issues} rel="noopener">GitHub</a>.
          </p>
        </article>
      </main>
      <SiteFooter />
    </>
  );
}
