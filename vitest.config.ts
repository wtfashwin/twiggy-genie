import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    environment: "node",
    setupFiles: ["tests/setup.ts"],
    // Coverage slows the heaviest geometry test (pod search at an H3 pentagon) about 13x, to ~22 s on a
    // 10-core laptop; CI runners have fewer cores, so the limit leaves room for that.
    testTimeout: 120_000,
    hookTimeout: 60_000,
    coverage: {
      // Every file the app ships is measured, including files no test imports yet.
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      reporter: ["text-summary", "json-summary", "html"],
      reportsDirectory: ".data/coverage",
      thresholds: { lines: 100, branches: 100, functions: 100, statements: 100 },
    },
  },
});
