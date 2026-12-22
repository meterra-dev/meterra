import type { Metadata } from "next";
import { CommandBlock } from "@/components/CopyButton";
import Link from "next/link";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { FACTORY, NETWORK, SITE } from "@/lib/site";

export const metadata: Metadata = { alternates: { canonical: "/docs" },
  title: "Docs",
  description: "Set up an onchain spending vault, attach backup credit, connect an agent, and use the seven tools to pay for compute within your limits.",
};

const SECTIONS = [
  ["overview", "Overview"],
  ["vault", "Set up a vault"],
  ["connect", "Connect an agent"],
  ["tools", "The seven tools"],
  ["marketplaces", "Marketplaces"],
  ["money", "How money moves"],
  ["backup", "Backup funding"],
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
            Meterra is an onchain spending vault with automatic backup credit so AI agents can pay for compute on TensorGrid,
            Latens, and idlex without holding your wallet. You set hard limits on Robinhood Chain, optionally plug in Morpho
            (including Longbow) or Priors as backup credit, and your agent connects over MCP to quote and buy within those rules.
            The vault refuses anything outside them.
          </p>
          <p>Three parts work together:</p>
          <ul>
            <li>
              <strong>The vault</strong>, a contract you own on Robinhood Chain. It holds your spending balance, enforces every limit,
              pays only addresses you approved, and can draw from attached backup credit inside those same limits.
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
              <strong>Fund the vault and optionally attach backup credit.</strong> Deposit USDG to cover normal spend, and plug in up
              to three backup credit sources (Morpho/Longbow or Priors) on the Backup tab so jobs keep running if your balance dips.
            </li>
            <li>
              <strong>Check the limits.</strong> A new vault starts with 4.00 USDG per GPU hour, 50 per job, 100 a day and 3 jobs at
              once per agent, with every marketplace and GPU model allowed. Change any of them on the Controls tab. The price limit
              is per GPU, so a machine with 8 GPUs may cost up to 8 times it, and the daily limit starts over at midnight in your
              time zone.
            </li>
            <li>
              <strong>Connect the agent.</strong> Run the command on the Agents tab on your agent&apos;s computer (see{" "}
              <a href="#connect">Connect an agent</a>). It sends you a link back here, where you approve the agent with an allowance
              (the most it may commit in total before you top it up) and send it a little ETH for network fees.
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
              quote. For idlex it is the agent&apos;s own payment wallet. <code>meterra doctor</code> lists the ones the agent
              knows about and gives one link to approve them all.
            </p>
          </div>

          <h2 id="connect">Connect an agent</h2>
          <p>
            Run one command on the computer where your agent runs. Your <Link href="/app">dashboard</Link> shows it with your vault
            already filled in. No Node.js needed.
          </p>
          <h3>macOS or Linux</h3>
          <CommandBlock command="curl -fsSL https://www.meterra.site/install.sh | sh -s 0xYourVault" />
          <h3>Windows (PowerShell)</h3>
          <CommandBlock command="$env:METERRA_VAULT='0xYourVault'; irm https://www.meterra.site/install.ps1 | iex" />
          <p>
            It installs Meterra, makes the agent&apos;s wallet on that computer (the key never leaves it), and connects Claude Code,
            Claude Desktop, Cursor, Windsurf, Codex and Hermes if they are installed. Then it opens a link to your dashboard, where
            you approve the agent and send it a little ETH for network fees. The rest sets itself up on first use: the TensorGrid
            sign-in, an SSH key for rented machines and the agent&apos;s payment wallet.
          </p>
          <p>
            Any other MCP app starts the server with the command <code>meterra</code>; for the OpenAI Agents SDK that is{" "}
            <code>{`MCPServerStdio(params={"command": "meterra"})`}</code>. Check everything with <code>meterra doctor</code>, update
            with <code>meterra update</code>, and see optional settings with <code>meterra --help</code>. With Node.js,{" "}
            <code>npx -y meterra</code> runs the same commands.
          </p>
          <p>
            No MCP support? <code>meterra serve</code> runs the same tools as a local HTTP API.
          </p>

          <h2 id="tools">The seven tools</h2>
          <p>Every amount is a USDG decimal string, such as <code>&quot;2.5&quot;</code>. Errors come back with a stable <code>code</code> and a <code>hint</code> saying what to do next.</p>
          <div className="handbook-scroll">
            <table className="stack-table">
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
                    <td className="stack-title"><code>{name}</code></td>
                    <td>{what}</td>
                    <td data-label="Moves money">{money}</td>
                    <td data-label="Inputs" className="stack-small">{inputs}</td>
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

          <h2 id="backup">Backup funding</h2>
          <p>
            A vault can borrow when a job costs more than it holds. You plug in up to three funding sources from the dashboard&apos;s
            Backup tab. When an agent opens a job the vault cannot pay for by itself, the vault borrows just the difference, at that
            moment, into itself. Nothing is borrowed while the vault can pay on its own, and every limit still applies: per job, per
            day, per agent and per GPU hour.
          </p>
          <p>
            Each source is a small contract made for one vault. It can send money only to that vault, and only the vault can ask it to
            borrow. When refunds or deposits arrive, anyone can call the vault&apos;s <code>settleFunding</code> to pay the sources back
            first; the hourly settle job does this too. Withdrawals never touch money held back for a repayment that is due soon.
          </p>
          <h3>Borrow against tokens, on Morpho</h3>
          <p>
            You deposit tokens you hold, such as USDe or a stock token, into the source, which keeps its own position on a Morpho
            market that lends USDG. Your wallet never gives Morpho any permission. You choose how far it may borrow against the
            tokens, always below the market&apos;s liquidation point, and you can take them back when nothing is owed. Interest is
            charged only while a loan is open. If the tokens fall in price far enough, Morpho can liquidate them, as with any Morpho
            loan. Longbow&apos;s markets are Morpho markets, so they work the same way.
          </p>
          <h3>A Priors credit line</h3>
          <p>
            Priors lends against an agent identity&apos;s credit line. You own the identity, and you make the source its delegate on
            Priors, which lets the source borrow on the line straight into the vault. The dashboard can open a line by depositing stock
            tokens with Priors; lines from an invite, your $PRIORS or Ethos work too. Loans run at least a week with a fixed fee, and
            the source repays each one a day before it is due, holding that money back in the vault so it is there in time.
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
            Only if you attach a backup credit source (Morpho/Longbow or Priors). Even then, every draw obeys your exact spending
            limits, borrowed funds never leave the vault, your wallet never approves Morpho directly, and spare balance repays
            sources automatically.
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
