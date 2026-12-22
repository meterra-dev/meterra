import type { Metadata, Viewport } from "next";
import "@fontsource-variable/geist/index.css";
import "@fontsource-variable/jetbrains-mono/index.css";
import "./globals.css";
import { SITE } from "@/lib/site";

export const metadata: Metadata = {
  metadataBase: new URL(SITE.url),
  title: {
    default: "Meterra: Onchain spending vaults for AI compute",
    template: "%s | Meterra",
  },
  description: SITE.description,
  applicationName: "Meterra",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "48x48" },
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    apple: "/apple-touch-icon.png",
  },
  manifest: "/site.webmanifest",
  openGraph: {
    type: "website",
    siteName: "Meterra",
    title: "Meterra: Onchain spending vaults for AI compute",
    description: SITE.description,
    images: [{ url: "/og.png?v=2", width: 1200, height: 630, alt: "Meterra" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Meterra: Onchain spending vaults for AI compute",
    description: SITE.description,
    images: ["/og.png?v=2"],
  },
};

export const viewport: Viewport = {
  themeColor: "#0B1512",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a className="jump-to-main" href="#main">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
