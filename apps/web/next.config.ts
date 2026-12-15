import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  transpilePackages: ["@meterra/core", "meterra"],
  // The old Vercel address, and links agents sent with it, move to the real domain with the path and query kept.
  async redirects() {
    return [{ source: "/:path*", has: [{ type: "host", value: "meterra-gamma.vercel.app" }], destination: "https://www.meterra.site/:path*", permanent: true }];
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default config;
