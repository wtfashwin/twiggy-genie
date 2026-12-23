import { createMCPClient, type MCPClient } from "@ai-sdk/mcp";
import { asSchema, type Tool } from "ai";
import { beforeAll, describe, expect, it } from "vitest";

import type { CartView, ProfileView } from "@/core/schemas";
import { compactTool, selectModelTools } from "@/server/agent/diet";
import { CONTEXT_TAG, genieInstructions, turnContext } from "@/server/agent/policy";
import { serveMcp } from "@/server/mcp/handler";
import { verifyApiToken } from "@/server/services/tokens";

import { mintToken, setupDb } from "./helpers";

// Parsed JSON in assertions: shape is checked by the expectations themselves.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

let mcp: MCPClient;
let tools: Record<string, Tool>;

beforeAll(async () => {
  await setupDb();
  const { userId } = (await verifyApiToken(await mintToken({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 })))!;
  mcp = await createMCPClient({
    name: "twiggy-diet-test",
    transport: { type: "http", url: "http://genie.internal/mcp", fetch: async (input, init) => serveMcp(new Request(input, init), { userId, client: "genie" }) },
  });
  tools = (await mcp.tools()) as Record<string, Tool>;
});

const call = async (name: string, args: Record<string, unknown>) => (await mcp.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; structuredContent: Json };

/** What the provider receives for the tools: name, description and input schema of each. */
async function definitions(set: Record<string, Tool>): Promise<string> {
  return JSON.stringify(await Promise.all(Object.entries(set).map(async ([name, t]) => ({ name, description: t.description, parameters: await asSchema(t.inputSchema).jsonSchema }))));
}

/** What the model reads for one result: the SDK's own conversion for the tool. */
async function modelText(t: Tool, output: unknown): Promise<string> {
  const out = await t.toModelOutput!({ toolCallId: "c", input: {}, output });
  return out.type === "content" ? out.value.map((p) => ("text" in p ? p.text : "")).join("") : String((out as { value: unknown }).value);
}

const subset = (names: string[], from: Record<string, Tool>) => Object.fromEntries(names.filter((n) => n in from).map((n) => [n, from[n]!]));

const PROFILE: ProfileView = {
  food_set: true,
  diet: "veg",
  allergens: ["peanut"],
  untracked_allergens: [],
  budget_inr: 500,
  city: "Bengaluru",
  deliver_to: { label: "Bengaluru city centre (test address)", city: "Bengaluru", is_default: true },
  usuals: [{ dish_id: "D1815", name: "Kadai Paneer (Regular)", restaurant_id: "R073", restaurant_name: "Tadka Cafe 73", times_ordered: 3, can_order: true }],
  recent_orders: [],
};
const CART: CartView = { items: [], item_count: 0, total_inr: 0, within_budget: true, high_value: false, reconfirmation_needed_for: [], constraints: {}, version: 1, notes: [] };
const context = () => `<${CONTEXT_TAG}>\n${turnContext({ profile: PROFILE, cart: CART, clarificationsUsed: 0, now: new Date("2026-12-22T13:00:00+05:30"), highValueThresholdInr: 1000 })}\n</${CONTEXT_TAG}>`;

describe("turn context", () => {
  it("presents the profile budget as a default the user's own request can exceed", () => {
    expect(context()).toContain("Default budget per order: ₹500. A default, not a limit");
  });

  it("tells the model to keep the quantity the user named, even above the default budget", () => {
    expect(genieInstructions(2000)).toContain("in the quantity the user named");
  });
});

describe("token diet", () => {
  it("cuts tool definitions and results by 40% or more", async () => {
    const turnTools = subset(selectModelTools(Object.keys(tools), { text: "something spicy under 300", hasActiveOrder: false }), tools);
    const compacted = Object.fromEntries(Object.entries(turnTools).map(([n, t]) => [n, compactTool(n, t)]));

    const toolsBefore = (await definitions(tools)).length;
    const toolsAfter = (await definitions(compacted)).length;

    const search = await call("search_restaurants", { query: "spicy paneer" });
    const menu = await call("get_menu", { restaurant_id: "R073" });
    const searchBefore = (await modelText(tools.search_restaurants!, search)).length;
    const searchAfter = (await modelText(compacted.search_restaurants!, search)).length;
    const menuBefore = (await modelText(tools.get_menu!, menu)).length;
    const menuAfter = (await modelText(compacted.get_menu!, menu)).length;

    // The first request of a turn: instructions + tools + the turn context. Results come on later steps.
    const fixed = genieInstructions(1000).length + context().length;
    const requestBefore = fixed + toolsBefore;
    const requestAfter = fixed + toolsAfter;

    // The second request also carries the search result, as every later step does.
    const secondBefore = requestBefore + searchBefore;
    const secondAfter = requestAfter + searchAfter;

    const report = { secondBefore, secondAfter, toolsBefore, toolsAfter, searchBefore, searchAfter, menuBefore, menuAfter, requestBefore, requestAfter };
    console.log("TOKEN DIET (chars)", JSON.stringify(report));

    expect(toolsAfter).toBeLessThanOrEqual(toolsBefore * 0.6);
    expect(toolsAfter).toBeLessThanOrEqual(4850); // 4700 before max_price_band was added and the quantity maximum dropped
    expect(searchAfter).toBeLessThanOrEqual(searchBefore * 0.6);
    expect(menuAfter).toBeLessThanOrEqual(menuBefore * 0.6);
    expect(requestAfter).toBeLessThanOrEqual(requestBefore * 0.65);
    expect(secondAfter).toBeLessThanOrEqual(secondBefore * 0.6);
  });

  it("still tells the model everything it needs to choose, explain and stay safe", async () => {
    const search = await call("search_restaurants", { query: "spicy paneer" });
    const text = await modelText(compactTool("search_restaurants", tools.search_restaurants!), search);
    const out = JSON.parse(text);
    const header: string[] = out.dish_fields;
    const source = search.structuredContent.results as Json[];
    expect(out.results).toHaveLength(source.length);
    out.results.forEach((r: Json, i: number) => {
      for (const key of ["restaurant_id", "name", "cuisine", "rating", "is_open", "can_order"]) expect(r[key]).toEqual(source[i][key]);
      r.matching_dishes.forEach((row: unknown[], j: number) => {
        const d = source[i].matching_dishes[j];
        for (const field of ["dish_id", "name", "price_inr", "veg_type", "jain_friendly", "spice_level", "allergens", "rating", "eta_minutes"]) {
          expect(row[header.indexOf(field)]).toEqual(d[field]);
        }
      });
    });
    expect(text).not.toContain("description");
  });

  it("keeps a refusal's code, message and hint", async () => {
    const failed = (await mcp.callTool({ name: "add_to_cart", arguments: { dish_id: "D9999" } })) as unknown;
    const out = await compactTool("add_to_cart", tools.add_to_cart!).toModelOutput!({ toolCallId: "c", input: {}, output: failed });
    expect(out.type).toBe("error-text");
    expect(JSON.parse((out as { value: string }).value).error).toMatchObject({ code: "DISH_NOT_FOUND", message: expect.stringContaining("D9999"), hint: expect.stringContaining("dish_id") });
  });

  it("keeps the preview's confirmation and cart facts after a real add", async () => {
    const found = await call("search_restaurants", { query: "paneer" });
    await call("set_cart_constraints", { max_total_inr: 450 });
    await call("add_to_cart", { dish_id: found.structuredContent.results[0].matching_dishes[0].dish_id });
    const preview = await call("preview_order", {});
    const text = await modelText(compactTool("preview_order", tools.preview_order!), preview);
    const out = JSON.parse(text);
    const src = preview.structuredContent;
    expect(out).toMatchObject({ confirmation_id: src.confirmation_id, expires_at: src.expires_at, total_inr: src.total_inr, requires_reconfirmation: src.requires_reconfirmation });
    expect(out.eta.total_minutes).toBe(src.eta.total_minutes);
    expect(out.items[0]).toMatchObject({ dish_id: src.items[0].dish_id, qty: 1, price_inr: src.items[0].price_inr, allergens: src.items[0].allergens });
    expect(text.length).toBeLessThan(JSON.stringify(src).length * 0.6);
  });
});
