import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // PGlite (local/dev database) loads its WASM and data files from its own package directory.
  serverExternalPackages: ["@electric-sql/pglite"],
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

export default nextConfig;
