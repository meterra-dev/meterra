import Link from "next/link";
import { SITE } from "@/lib/site";
import { Year } from "./Year";

export function SiteFooter() {
  const year = new Date().getFullYear();
  return (
    <footer className="basebar">
      <div className="ticks ticks-ink" aria-hidden="true" />
      <div className="frame">
        <Link href="/" aria-label="Meterra home" className="basebar-mark">
          <img src="/wordmark-ink.svg" alt="Meterra" width={1079} height={210} />
        </Link>
        <nav className="basebar-links" aria-label="Footer">
          <Link href="/app">Dashboard</Link>
          <Link href="/docs">Docs</Link>
          <Link href="/docs#api">HTTP API</Link>
          <Link href="/docs#tools">Agent tools</Link>
          <Link href="/docs#security">Security model</Link>
          <a href={SITE.github} rel="noopener">
            GitHub
          </a>
          <Link href="/terms">Terms</Link>
          <Link href="/privacy">Privacy</Link>
        </nav>
        <p className="basebar-small">
          &copy; <Year initial={year} /> Meterra
        </p>
      </div>
    </footer>
  );
}
