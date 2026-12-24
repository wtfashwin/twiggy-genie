import { withBotId } from "botid/next/config";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // PGlite (local/dev database) loads its WASM and data files from its own package directory.
  serverExternalPackages: ["@electric-sql/pglite"],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          // No script-src: that needs a per-request nonce. These three need none and close framing, plugins and base-tag injection.
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'" },
          { key: "Permissions-Policy", value: "camera=(), geolocation=(self), microphone=(self)" },
        ],
      },
      // A group order link is a secret while the group is open: the join page never sends it on in a Referer header.
      { source: "/group/:code", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
      // Account data must never sit in a shared or browser cache.
      ...["/api/auth/:path*", "/api/profile", "/api/me"].map((source) => ({ source, headers: [{ key: "Cache-Control", value: "no-store" }] })),
    ];
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default withBotId(nextConfig);
