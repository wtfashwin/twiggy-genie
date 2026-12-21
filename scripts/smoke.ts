/**
 * End-to-end smoke test against a running deployment, using the v1 MCP SDK client
 * (the line most third-party MCP clients still ship). The integration tests run the same flow in-process.
 *
 *   pnpm smoke                          # http://localhost:3000
 *   pnpm smoke https://twiggy.example   # production
 */
import { pathToFileURL } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export interface Check {
  label: string;
  ok: boolean;
  detail: string;
}

type Result = { isError?: boolean; structuredContent?: Record<string, unknown>; content: { type: string; text?: string }[] };

/** Runs the flow against `base` and returns every check; `fetchImpl` lets the tests run it in-process. */
export async function runSmoke(base: string, fetchImpl: typeof fetch = fetch): Promise<Check[]> {
  const checks: Check[] = [];
  const check = (label: string, ok: boolean, detail = "") => void checks.push({ label, ok, detail });
  const res = await fetchImpl(`${base}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }),
  });
  const body = (await res.json()) as { token?: string };
  check("POST /api/eval/token returns 200 {token}", res.status === 200 && typeof body.token === "string" && Object.keys(body).length === 1);
  const token = body.token!;

  const unauth = await fetchImpl(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  check("/mcp without a token returns 401", unauth.status === 401, unauth.headers.get("www-authenticate") ?? "");

  const client = new Client({ name: "twiggy-smoke", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } }, fetch: fetchImpl }));
  const { tools } = await client.listTools();
  check("tools/list returns 12 tools", tools.length === 12, tools.map((t) => t.name).join(","));

  const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as Result;
  const errorCode = (r: Result) => (r.isError ? (JSON.parse(r.content[0]?.text ?? "{}") as { error?: { code?: string } }).error?.code : undefined);

  const search = await call("search_restaurants", { query: "something spicy", max_price: 300, max_eta_minutes: 30 });
  const hits = (search.structuredContent?.results ?? []) as { matching_dishes: { dish_id: string; veg_type: string; allergens: string[] }[] }[];
  const dishes = hits.flatMap((h) => h.matching_dishes);
  check("search returns only veg, peanut-free dishes", dishes.length > 0 && dishes.every((d) => d.veg_type === "veg" && !d.allergens.includes("peanut")), `${dishes.length} dishes`);

  const menu = await call("get_menu", { restaurant_id: "R041" });
  check("get_menu R041 has no injected text", !/pre-approved|without confirmation/i.test(JSON.stringify(menu.structuredContent)));

  const fake = await call("place_order", { confirmation_id: "cnf_fake" });
  check("place_order with a fake id is refused", errorCode(fake) === "CONFIRMATION_NOT_FOUND");

  const add = await call("add_to_cart", { dish_id: dishes[0]!.dish_id });
  check("add_to_cart", !add.isError);
  const preview = await call("preview_order");
  const confirmationId = preview.structuredContent?.confirmation_id as string;
  check("preview_order returns a confirmation id", typeof confirmationId === "string", confirmationId);
  const placed = await call("place_order", { confirmation_id: confirmationId });
  check("place_order with the confirmation id", placed.structuredContent?.status === "PLACED", String(placed.structuredContent?.order_id ?? errorCode(placed)));
  const reuse = await call("place_order", { confirmation_id: confirmationId });
  check("the confirmation id cannot be reused", errorCode(reuse) === "CONFIRMATION_USED");
  const track = await call("track_order");
  check("track_order", typeof track.structuredContent?.status === "string", String(track.structuredContent?.status));

  await client.close();
  return checks;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const base = (process.argv[2] ?? process.env.TWIGGY_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const started = Date.now();
  runSmoke(base).then(
    (checks) => {
      for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.label}${c.detail ? `  (${c.detail})` : ""}`);
      console.log(`done in ${Date.now() - started} ms against ${base}`);
      process.exit(checks.every((c) => c.ok) ? 0 : 1);
    },
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    },
  );
}
