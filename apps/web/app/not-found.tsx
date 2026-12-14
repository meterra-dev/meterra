import Link from "next/link";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";

export const metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <>
      <SiteHeader />
      <main id="main" className="wrap lost">
        <p className="code" aria-hidden="true">404</p>
        <h1 className="sr">Page not found</h1>
        <p>This page does not exist. The link may be old, or the address may have a typo.</p>
        <div className="actions">
          <Link className="btn btn-primary" href="/">
            Go to the home page
          </Link>
          <Link className="btn" href="/docs">
            Read the docs
          </Link>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
