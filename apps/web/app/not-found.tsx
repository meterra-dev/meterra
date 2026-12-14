import Link from "next/link";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { Watcher } from "@/components/Watcher";

export const metadata = { title: "Page not found", robots: { index: false } };

export default function NotFound() {
  return (
    <>
      <SiteHeader />
      <main id="main" className="frame lost">
        <Watcher className="watcher" needles={{ degrees: [-118, 64] }} tilt={-8} label="The Meterra watcher, looking two ways at once" />
        <div>
          <h1>Nothing to measure here</h1>
          <p>This page does not exist. The link may be old, or the address may have a typo.</p>
          <div className="next-steps">
            <Link className="pill pill-mint" href="/">
              Go to the home page
            </Link>
            <Link className="go-link" href="/docs">
              Read the docs
            </Link>
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
