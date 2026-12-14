import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage } from "@/components/LegalPage";
import { SITE } from "@/lib/site";

export const metadata: Metadata = { alternates: { canonical: "/terms" }, title: "Terms of Service", description: "The terms for using Meterra's website, dashboard, agent tools and contracts." };

export default function Terms() {
  return (
    <LegalPage
      title="Terms of Service"
      sections={[
        {
          id: "agreement",
          heading: "Using Meterra",
          body: (
            <>
              <p>
                These terms cover the Meterra website, dashboard, hosted API, the <code>meterra</code> agent tools and the Meterra
                smart contracts (together, &quot;Meterra&quot;). By using Meterra you agree to them. If you do not agree, do not use it.
              </p>
              <p>Meterra is in public preview. Features may change, and parts may be unavailable or stop working.</p>
            </>
          ),
        },
        {
          id: "what",
          heading: "What Meterra is",
          body: (
            <>
              <p>
                Meterra is software. It helps you keep USDG in a vault contract you control and lets AI agents you authorize buy
                compute from third-party marketplaces within limits you set. Meterra does not hold your funds, operate GPUs, run
                the marketplaces, or act as your agent, broker, bank or adviser.
              </p>
              <p>
                Your vault is a contract on Robinhood Chain. Only your wallet controls it. Transactions on a public blockchain are
                final once confirmed, and Meterra cannot reverse, cancel or refund them.
              </p>
            </>
          ),
        },
        {
          id: "responsibilities",
          heading: "Your responsibilities",
          body: (
            <ul>
              <li>Keep your wallet and your agents&apos; keys secure. Anyone with a key can act as its owner.</li>
              <li>Choose your limits, agents and approved payment addresses with care, and check addresses before approving them.</li>
              <li>Watch what your agents do. You are responsible for the purchases they make within the limits you set.</li>
              <li>Follow the laws that apply to you, and each marketplace&apos;s own terms when you buy from it.</li>
              <li>Do not use Meterra for unlawful activity, to harm others, or to attack Meterra or the marketplaces.</li>
            </ul>
          ),
        },
        {
          id: "marketplaces",
          heading: "Marketplaces",
          body: (
            <p>
              Compute is sold by independent marketplaces under their own terms, prices and refund policies. Meterra shows their
              offers and passes on their payment instructions, but does not control or guarantee their service, availability, pricing
              or refunds. Disputes about delivered compute are between you and the marketplace; Meterra&apos;s receipts are evidence
              to help, not a guarantee of any outcome.
            </p>
          ),
        },
        {
          id: "fees",
          heading: "Fees",
          body: (
            <p>
              Meterra charges a fee of up to 1% of the value of compute delivered, taken from the vault when a job settles. The
              contract enforces the 1% cap. Network fees on Robinhood Chain and marketplace prices are separate and are not set by
              Meterra. See the <Link href="/docs#money">docs</Link> for how fees are calculated.
            </p>
          ),
        },
        {
          id: "risks",
          heading: "Risks",
          body: (
            <>
              <p>Using Meterra involves risks you accept by using it, including:</p>
              <ul>
                <li>Bugs in the contracts or software. The contracts are tested but have not been independently audited.</li>
                <li>A marketplace failing to deliver, changing its terms, or keeping refunds as its own credit.</li>
                <li>An agent making purchases you did not expect, within the limits you set.</li>
                <li>Loss or theft of keys, network outages, and the value or availability of USDG.</li>
              </ul>
            </>
          ),
        },
        {
          id: "warranty",
          heading: "No warranty",
          body: (
            <p>
              Meterra is provided &quot;as is&quot; and &quot;as available&quot;, without warranties of any kind, express or implied,
              including merchantability, fitness for a particular purpose and non-infringement. To the fullest extent the law allows,
              the people who build and run Meterra are not liable for indirect, incidental, special or consequential damages, or for
              lost funds, profits or data, arising from your use of Meterra.
            </p>
          ),
        },
        {
          id: "open-source",
          heading: "Open source",
          body: (
            <p>
              The source code is published on{" "}
              <a href={SITE.github} rel="noopener">
                GitHub
              </a>{" "}
              under the license stated there. That license governs your use of the code itself.
            </p>
          ),
        },
        {
          id: "changes",
          heading: "Changes and contact",
          body: (
            <p>
              We may update these terms; the date at the top shows the latest version, and continuing to use Meterra means you
              accept it. Questions go to{" "}
              <a href={SITE.issues} rel="noopener">
                Meterra&apos;s GitHub issues
              </a>
              .
            </p>
          ),
        },
      ]}
    />
  );
}
