import { SiteHeader } from "./SiteHeader";
import { SiteFooter } from "./SiteFooter";
import { SITE } from "@/lib/site";

export function LegalPage({ title, sections }: { title: string; sections: { id: string; heading: string; body: React.ReactNode }[] }) {
  return (
    <>
      <SiteHeader />
      <main id="main" className="frame handbook">
        <nav className="handbook-index" aria-label="On this page">
          <ol>
            {sections.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`}>{s.heading}</a>
              </li>
            ))}
          </ol>
        </nav>
        <article className="handbook-text">
          <h1>{title}</h1>
          <p className="handbook-date">Last updated {SITE.legalUpdated}</p>
          {sections.map((s) => (
            <section key={s.id}>
              <h2 id={s.id}>{s.heading}</h2>
              {s.body}
            </section>
          ))}
        </article>
      </main>
      <SiteFooter />
    </>
  );
}
