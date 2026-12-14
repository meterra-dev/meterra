import Link from "next/link";
import { PREVIEW_NOTE, SITE } from "@/lib/site";
import { Year } from "./Year";

export function SiteFooter() {
  const year = new Date().getFullYear();
  return (
    <footer className="site-footer">
      <div className="wrap">
        <div className="top">
          <div className="brand">
            <Link href="/" aria-label="Meterra home" className="logo-link">
              <img src="/logo.svg" alt="Meterra" width={143} height={26} />
            </Link>
            <p>Measure, procure, settle. GPU budgets for AI agents, paid in USDG.</p>
          </div>
          <nav className="footer-links" aria-label="Footer">
            <Link href="/app">Dashboard</Link>
            <a href={SITE.github} rel="noopener">
              GitHub
            </a>
            <Link href="/docs">Docs</Link>
            <Link href="/docs#api">HTTP API</Link>
            <Link href="/docs#tools">Agent tools</Link>
            <Link href="/terms">Terms of Service</Link>
            <Link href="/docs#security">Security model</Link>
            <Link href="/privacy">Privacy Policy</Link>
          </nav>
        </div>
        <p className="preview-note" id="preview">
          <span className="badge">Preview</span> {PREVIEW_NOTE}
        </p>
        <div className="bottom">
          <span>&copy; <Year initial={year} /> Meterra</span>
          <span>Settles in USDG on Robinhood Chain</span>
        </div>
      </div>
    </footer>
  );
}
