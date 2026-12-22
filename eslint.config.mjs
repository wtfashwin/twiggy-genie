import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Layering: src/core is pure domain logic shared by REST, MCP, the agent and tests.
  {
    files: ["src/core/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/server/*", "@/app/*", "next", "next/*", "drizzle-orm", "drizzle-orm/*", "pg", "@electric-sql/*", "node:*", "react"],
              message: "src/core must stay pure: no framework, database, Node or React imports.",
            },
          ],
        },
      ],
    },
  },
  // Services and the MCP layer never import Next.js route code.
  {
    files: ["src/server/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [{ group: ["@/app/*"], message: "src/server must not depend on src/app." }] }],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    ".data/**",
    ".claude/worktrees/**",
  ]),
]);

export default eslintConfig;
