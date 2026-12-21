/**
 * End-to-end smoke test of a running server with the v1 MCP SDK client (flow in scripts/smoke-flow.ts).
 *
 *   pnpm smoke                          # http://localhost:3000
 *   pnpm smoke https://twiggy.example   # production
 */
import { runSmoke } from "./smoke-flow";

const base = (process.argv[2] ?? process.env.TWIGGY_URL ?? "http://localhost:3000").replace(/\/$/, "");
const started = Date.now();
try {
  const checks = await runSmoke(base);
  for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.label}${c.detail ? `  (${c.detail})` : ""}`);
  console.log(`done in ${Date.now() - started} ms against ${base}`);
  process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
