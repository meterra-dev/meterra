import type { Metadata } from "next";
import { LegalPage } from "@/components/LegalPage";
import { SITE } from "@/lib/site";

export const metadata: Metadata = { alternates: { canonical: "/privacy" }, title: "Privacy Policy", description: "What Meterra collects, what it does not, and where your data goes." };

export default function Privacy() {
  return (
    <LegalPage
      title="Privacy Policy"
      sections={[
        {
          id: "summary",
          heading: "In short",
          body: (
            <p>
              Meterra has no accounts and asks for no name or email. The website sets no cookies and uses no analytics or tracking.
              Your agents&apos; keys and rental details stay on the machines where the agents run.
            </p>
          ),
        },
        {
          id: "website",
          heading: "The website and dashboard",
          body: (
            <>
              <p>
                When you connect a wallet, the dashboard reads your public wallet address from your wallet extension to find your
                vaults. Transactions are signed in your wallet; Meterra never sees your private key.
              </p>
              <p>
                Pages and the hosted API run on our hosting provider, which keeps standard request logs (such as IP address, time,
                requested page and browser type) for security and reliability. We do not combine these logs with other data.
              </p>
            </>
          ),
        },
        {
          id: "chain",
          heading: "Public blockchain data",
          body: (
            <p>
              Vaults, deposits, limits, approved addresses, jobs and receipt hashes are recorded on Robinhood Chain, which is public
              and permanent. Anyone can read them, and neither Meterra nor anyone else can delete them. Detailed receipts and workload
              information stay off chain on the agent&apos;s machine.
            </p>
          ),
        },
        {
          id: "agents",
          heading: "The agent tools",
          body: (
            <p>
              The <code>meterra</code> package runs on your machine. It keeps transaction records, including rental access tokens, in
              a file only your user account can read, and sends no telemetry. It talks directly to the marketplaces you buy from and
              to Robinhood Chain.
            </p>
          ),
        },
        {
          id: "third-parties",
          heading: "Marketplaces and other services",
          body: (
            <p>
              When an agent buys compute, the marketplace receives what it needs to sell it to you, such as the paying address, an
              SSH public key and the job you submit. Their privacy policies apply to that data. Live prices on this website are read
              from the marketplaces by our server; your browser does not contact them.
            </p>
          ),
        },
        {
          id: "contact",
          heading: "Changes and contact",
          body: (
            <p>
              We will update this page if any of this changes; the date at the top shows the latest version. Questions go to{" "}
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
