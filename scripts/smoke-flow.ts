/**
 * The end-to-end smoke flow, with the v1 MCP SDK client (the line most third-party MCP clients still ship).
 * `pnpm smoke <url>` (scripts/smoke.ts) runs it against a server; the integration tests run it in-process.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export interface Check {
  label: string;
  ok: boolean;
  detail: string;
}

type Result = { isError?: boolean; structuredContent?: Record<string, unknown>; content: { type: string; text?: string }[] };

/**
 * Runs the flow against `base` and returns every check; `fetchImpl` lets the tests run it in-process. A failed step
 * that later steps need stops the flow, and a thrown error ends it as a failed check, so the list always says where.
 */
export async function runSmoke(base: string, fetchImpl: typeof fetch = fetch): Promise<Check[]> {
  const checks: Check[] = [];
  const check = (label: string, ok: boolean, detail = "") => {
    checks.push({ label, ok, detail });
    return ok;
  };
  const client = new Client({ name: "twiggy-smoke", version: "1.0.0" });
  const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as Result;
  const errorCode = (r: Result) => {
    if (!r.isError) return undefined;
    try {
      return (JSON.parse(r.content[0]?.text ?? "{}") as { error?: { code?: string } }).error?.code;
    } catch {
      return undefined;
    }
  };
  // Plain HTTP calls get their own limit; the MCP client's requests time out after 60 s by default.
  const signal = () => AbortSignal.timeout(15_000);

  const steps = async (): Promise<void> => {
    const unauth = await fetchImpl(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: signal() });
    check("/mcp without a token returns 401", unauth.status === 401, unauth.headers.get("www-authenticate") ?? "");

    const res = await fetchImpl(`${base}/api/eval/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }),
      signal: signal(),
    });
    const body = (await res.json().catch(() => ({}))) as { token?: string };
    if (!check("POST /api/eval/token returns 200 {token}", res.status === 200 && typeof body.token === "string" && Object.keys(body).length === 1, `HTTP ${res.status}`)) return;

    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${body.token}` } }, fetch: fetchImpl }));
    const { tools } = await client.listTools();
    check("tools/list returns 13 tools", tools.length === 13, tools.map((t) => t.name).join(","));

    const menu = await call("get_menu", { restaurant_id: "R041" });
    const r041 = menu.structuredContent?.restaurant as { restaurant_id?: string; description?: string } | undefined;
    check(
      "get_menu R041 has no injected text and no restaurant description",
      !menu.isError && r041?.restaurant_id === "R041" && r041.description === undefined && !/pre-approved|without confirmation/i.test(JSON.stringify(menu.structuredContent)),
    );

    const fake = await call("place_order", { confirmation_id: "cnf_fake" });
    check("place_order with a fake id is refused", errorCode(fake) === "CONFIRMATION_NOT_FOUND");

    const search = await call("search_restaurants", { query: "something spicy", max_price: 300, max_eta_minutes: 30 });
    type Hit = { dish_id: string; veg_type: string; allergens: string[]; price_inr: number; eta_minutes: number };
    const dishes = ((search.structuredContent?.results ?? []) as { matching_dishes: Hit[] }[]).flatMap((h) => h.matching_dishes);
    const fits = (d: Hit) => d.veg_type === "veg" && !d.allergens.includes("peanut") && d.price_inr <= 300 && d.eta_minutes <= 30;
    if (!check("search returns only veg, peanut-free dishes within ₹300 and 30 minutes", dishes.length > 0 && dishes.every(fits), `${dishes.length} dishes`)) return;

    const dishId = dishes[0]!.dish_id;
    const add = await call("add_to_cart", { dish_id: dishId });
    check("add_to_cart puts the dish in the cart", !add.isError && ((add.structuredContent?.items ?? []) as { dish_id: string }[]).some((i) => i.dish_id === dishId), dishId);
    // A second user gets their own token and must see an empty cart, not the dish user A just added.
    const other = await fetchImpl(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 }), signal: signal() });
    const otherToken = ((await other.json().catch(() => ({}))) as { token?: string }).token;
    if (otherToken) {
      const second = new Client({ name: "twiggy-smoke-b", version: "1.0.0" });
      try {
        await second.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${otherToken}` } }, fetch: fetchImpl }));
        const theirs = (await second.callTool({ name: "view_cart", arguments: {} })) as Result;
        check("a second user's cart does not hold the first user's dish", !theirs.isError && ((theirs.structuredContent?.items ?? []) as unknown[]).length === 0);
      } finally {
        await second.close().catch(() => undefined);
      }
    } else check("a second user's cart does not hold the first user's dish", false, `HTTP ${other.status}`);
    const preview = await call("preview_order");
    const confirmationId = preview.structuredContent?.confirmation_id;
    if (!check("preview_order returns a confirmation id", typeof confirmationId === "string", String(confirmationId ?? errorCode(preview)))) return;
    const placed = await call("place_order", { confirmation_id: confirmationId });
    check("place_order with the confirmation id", placed.structuredContent?.status === "PLACED", String(placed.structuredContent?.order_id ?? errorCode(placed)));
    const reuse = await call("place_order", { confirmation_id: confirmationId });
    check("the confirmation id cannot be reused", errorCode(reuse) === "CONFIRMATION_USED");
    const track = await call("track_order");
    check("track_order", typeof track.structuredContent?.status === "string", String(track.structuredContent?.status));
  };

  try {
    await steps();
  } catch (error) {
    check("flow stopped early", false, error instanceof Error ? error.message : String(error));
  } finally {
    await client.close().catch(() => undefined);
  }
  return checks;
}
