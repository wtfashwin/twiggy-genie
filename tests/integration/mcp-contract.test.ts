import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { Catalogue, Dish } from "@/core/catalogue";
import { CUISINES } from "@/core/constants";
import type { CartView, OrderView, PlaceResult, Preview, SearchResult } from "@/core/schemas";
import { eq } from "drizzle-orm";

import { getConfig, resetConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { profiles, restaurants } from "@/server/db/schema";
import { getCatalogue } from "@/server/services/catalogue";
import { verifyApiToken } from "@/server/services/tokens";

import { runSmoke } from "../../scripts/smoke-flow";
import { appFetch, connect, evalTokenResponse, expectError, expectOk, mintToken, setupDb } from "./helpers";

let cat: Catalogue;

beforeAll(async () => {
  await setupDb();
  cat = await getCatalogue();
});

afterEach(() => {
  vi.useRealTimers();
});

/** An open Bengaluru dish matching a predicate, cheapest first. */
function dishIn(city: string, pred: (d: Dish) => boolean, minPrice = 0): Dish {
  const found = [...cat.dishes.values()]
    .filter((d) => {
      const r = cat.restaurants.get(d.restaurantId)!;
      return r.city === city && r.isOpen && d.priceInr >= minPrice && pred(d);
    })
    .sort((a, b) => a.priceInr - b.priceInr || a.id.localeCompare(b.id))[0];
  if (!found) throw new Error("no dish matches");
  return found;
}

async function previewed(client: Client, dish: Dish, quantity = 1): Promise<Preview> {
  await expectOk(client, "add_to_cart", { dish_id: dish.id, quantity });
  return expectOk<Preview>(client, "preview_order");
}

async function user(profile: { diet: string; allergens?: string[]; city?: string; budget?: number }): Promise<Client> {
  return connect(await mintToken({ city: "Bengaluru", allergens: [], ...profile }));
}

describe("POST /api/eval/token (grader contract)", () => {
  it("returns 200 with exactly {token}", async () => {
    const res = await evalTokenResponse({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["token"]);
    expect(body.token).toMatch(/^twg_/);
  });

  it("accepts common spellings and rejects unknown cities with the supported list", async () => {
    expect((await evalTokenResponse({ diet: "Non-Veg", allergens: ["Peanuts", "milk"], city: "Bangalore" })).status).toBe(200);
    const bad = await evalTokenResponse({ diet: "veg", allergens: [], city: "Atlantis" });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(await bad.json())).toMatch(/Bengaluru/);
  });

  it("keeps the f6d3a98 error body for a budget that is not a number", async () => {
    const res = await evalTokenResponse({ diet: "veg", city: "Pune", budget: "lots" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: { code: "INVALID_INPUT", message: "budget must be a number of rupees." } });
  });

  it("rejects a body that is not JSON", async () => {
    expect((await evalTokenResponse("{nope")).status).toBe(400);
  });

  it("refuses an allergen list far beyond any real profile, and still takes a long real one", async () => {
    const many = Array.from({ length: 5000 }, (_, i) => `allergen${i}`);
    expect((await evalTokenResponse({ diet: "veg", allergens: many, city: "Pune" })).status).toBe(400);
    expect((await evalTokenResponse({ diet: "veg", allergens: many.join(","), city: "Pune" })).status).toBe(400);
    expect((await evalTokenResponse({ diet: "veg", allergens: ["x".repeat(5000)], city: "Pune" })).status).toBe(400);
    const real = ["peanut", "milk", "egg", "soy", "wheat", "shellfish", "fish", "sesame", "mustard", "mushroom", "celery", "lupin"];
    expect((await evalTokenResponse({ diet: "veg", allergens: real, city: "Pune" })).status).toBe(200);
    expect((await evalTokenResponse({ diet: "veg", allergens: real.join(", "), city: "Pune" })).status).toBe(200);
  });
});

describe("MCP transport and auth", () => {
  it("rejects a missing or wrong token with 401 and a plain Bearer challenge", async () => {
    const { POST } = await import("@/app/mcp/route");
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    for (const auth of [undefined, "Bearer twg_wrong", "Basic abc"]) {
      const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
      if (auth) headers.authorization = auth;
      const res = await POST(new Request("http://twiggy.test/mcp", { method: "POST", headers, body }));
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
      expect(res.headers.get("www-authenticate")).not.toMatch(/resource_metadata/);
    }
  });

  it("answers 429 with Retry-After once a token exceeds its request budget", async () => {
    process.env.RATE_LIMIT_MCP_TOKEN = "2/1m";
    resetConfig();
    try {
      const { POST } = await import("@/app/mcp/route");
      const token = await mintToken({ diet: "veg", city: "Pune" });
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      const headers = { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
      const send = () => POST(new Request("http://twiggy.test/mcp", { method: "POST", headers, body }));
      expect((await send()).status).toBe(200);
      expect((await send()).status).toBe(200);
      const limited = await send();
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    } finally {
      delete process.env.RATE_LIMIT_MCP_TOKEN;
      resetConfig();
    }
  });

  it("refuses an address with 429 once its failed authentications pass the budget", async () => {
    process.env.RATE_LIMIT_MCP_AUTH_FAILURE_IP = "3/1m";
    process.env.TRUST_PROXY = "1";
    resetConfig();
    try {
      const { POST } = await import("@/app/mcp/route");
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      const send = (auth?: string) => {
        const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream", "x-real-ip": "203.0.113.7" };
        if (auth) headers.authorization = auth;
        return POST(new Request("http://twiggy.test/mcp", { method: "POST", headers, body }));
      };
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) statuses.push((await send(`Bearer unknown-${i}`)).status);
      expect(statuses.slice(0, 3)).toEqual([401, 401, 401]);
      const limited = await send("Bearer unknown-last");
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    } finally {
      delete process.env.RATE_LIMIT_MCP_AUTH_FAILURE_IP;
      delete process.env.TRUST_PROXY;
      resetConfig();
    }
  });

  it("keeps serving valid tokens from an address whose failed authentications are over budget", async () => {
    process.env.RATE_LIMIT_MCP_AUTH_FAILURE_IP = "2/1m";
    resetConfig();
    try {
      const { POST } = await import("@/app/mcp/route");
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      const send = (auth: string) => {
        const headers = { authorization: auth, "content-type": "application/json", accept: "application/json, text/event-stream" };
        return POST(new Request("http://twiggy.test/mcp", { method: "POST", headers, body }));
      };
      for (let i = 0; i < 4; i++) await send(`Bearer unknown-${i}`);
      expect((await send("Bearer unknown-over")).status).toBe(429);
      for (let i = 0; i < 3; i++) expect((await send(`Bearer ${await mintToken({ diet: "veg", city: "Pune" })}`)).status).toBe(200);
    } finally {
      delete process.env.RATE_LIMIT_MCP_AUTH_FAILURE_IP;
      resetConfig();
    }
  });

  it("lists the 18 tools, each with typed input and output schemas and no address parameter", async () => {
    const client = await user({ diet: "veg" });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "add_to_cart",
        "cancel_order",
        "clear_cart",
        "get_group_order",
        "get_menu",
        "get_profile",
        "join_group_order",
        "leave_group_order",
        "place_order",
        "preview_order",
        "search_restaurants",
        "set_cart_constraints",
        "share_group_order",
        "start_group_order",
        "suggest_dishes",
        "track_order",
        "update_cart_item",
        "view_cart",
      ].sort(),
    );
    for (const t of tools) {
      expect(t.outputSchema, t.name).toBeDefined();
      expect(t.inputSchema.type, t.name).toBe("object");
      expect(JSON.stringify(t.inputSchema), t.name).not.toMatch(/address/i);
    }
    expect(tools.find((t) => t.name === "place_order")?.annotations?.destructiveHint).toBe(true);
    expect(tools.find((t) => t.name === "search_restaurants")?.annotations?.readOnlyHint).toBe(true);
    expect(client.getInstructions()).toMatch(/explicit/);
  });

  it("the v1 TypeScript SDK client completes the smoke flow: token, 401, tools, guardrails, single-use confirmation", async () => {
    const checks = await runSmoke("http://twiggy.test", appFetch);
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    expect(checks).toHaveLength(12);
  });
});

describe("guardrails hold for any client", () => {
  it("search only returns dishes that fit the profile", async () => {
    const client = await user({ diet: "veg", allergens: ["peanut"] });
    const r = await expectOk<SearchResult>(client, "search_restaurants", { query: "street food", limit: 20 });
    const dishes = r.results.flatMap((h) => h.matching_dishes);
    expect(dishes.length).toBeGreaterThan(0);
    expect(dishes.every((d) => d.veg_type === "veg" && !d.allergens.includes("peanut"))).toBe(true);
  });

  it("refuses to add a dish with the user's allergen, and offers safe alternatives", async () => {
    const client = await user({ diet: "nonveg", allergens: ["peanut"] });
    const peanut = dishIn("Bengaluru", (d) => d.allergens.includes("peanut"));
    const err = await expectError(client, "add_to_cart", { dish_id: peanut.id });
    expect(err.code).toBe("ALLERGEN_CONFLICT");
    const alts = err.safe_alternatives as { dish_id: string }[];
    expect(alts.every((a) => !cat.dishes.get(a.dish_id)!.allergens.includes("peanut"))).toBe(true);
    const cart = await expectOk<CartView>(client, "view_cart");
    expect(cart.items).toEqual([]);
  });

  describe("an allergen the data does not track (matched by dish name)", () => {
    const named = (d: { name: string }) => /\bchicken\b/i.test(d.name);

    it("is left out of search and get_menu, and add_to_cart refuses the dish", async () => {
      const client = await user({ diet: "nonveg", allergens: ["Chicken"] });
      const chicken = dishIn("Bengaluru", (d) => named(d));
      const found = await expectOk<SearchResult>(client, "search_restaurants", { query: "chicken", limit: 20 });
      const shown = [...found.results, ...(found.alternatives ?? []).flatMap((a) => a.results)].flatMap((h) => h.matching_dishes);
      expect(shown.some(named)).toBe(false);
      const menu = await expectOk<{ dishes: { name: string }[]; hidden_for_your_profile: { name: string }[] }>(client, "get_menu", { restaurant_id: chicken.restaurantId });
      expect(menu.dishes.some(named)).toBe(false);
      expect(menu.hidden_for_your_profile.some(named)).toBe(true);
      const err = await expectError(client, "add_to_cart", { dish_id: chicken.id });
      expect(err.code).toBe("ALLERGEN_CONFLICT");
      expect(err.message).toMatch(/dish name/);
      expect((err.safe_alternatives as { name: string }[]).some(named)).toBe(false);
    });

    it("stops a cart built before the profile change at update_cart_item and preview_order", async () => {
      const token = await mintToken({ diet: "nonveg", city: "Bengaluru", allergens: [] });
      const client = await connect(token);
      const chicken = dishIn("Bengaluru", (d) => named(d));
      await expectOk(client, "add_to_cart", { dish_id: chicken.id });
      const { userId } = (await verifyApiToken(token))!;
      await (await getDb()).update(profiles).set({ untrackedAllergens: ["chicken"] }).where(eq(profiles.userId, userId));
      expect((await expectError(client, "update_cart_item", { dish_id: chicken.id, quantity: 2 })).code).toBe("ALLERGEN_CONFLICT");
      expect((await expectError(client, "preview_order")).code).toBe("ALLERGEN_CONFLICT");
      await expectOk(client, "update_cart_item", { dish_id: chicken.id, quantity: 0 });
    });
  });

  it("refuses to break the diet: egg dishes for a vegetarian, non-Jain dishes for a Jain user", async () => {
    const veg = await user({ diet: "veg" });
    expect((await expectError(veg, "add_to_cart", { dish_id: dishIn("Bengaluru", (d) => d.vegType === "egg").id })).code).toBe("DIET_CONFLICT");
    const jain = await user({ diet: "jain" });
    const notJain = dishIn("Bengaluru", (d) => d.vegType === "veg" && !d.jainFriendly);
    expect((await expectError(jain, "add_to_cart", { dish_id: notJain.id })).code).toBe("DIET_CONFLICT");
  });

  it("refuses dishes from a closed restaurant", async () => {
    const client = await user({ diet: "nonveg" });
    const closed = cat.dishesByRestaurant.get("R013")![0]!;
    expect((await expectError(client, "add_to_cart", { dish_id: closed.id })).code).toBe("RESTAURANT_CLOSED");
  });

  it("refuses to place the order if the restaurant closes after the preview", async () => {
    const client = await user({ diet: "nonveg" });
    const dish = dishIn("Bengaluru", () => true);
    const preview = await previewed(client, dish);
    const restaurant = cat.restaurants.get(dish.restaurantId) as { isOpen: boolean };
    restaurant.isOpen = false;
    const db = await getDb();
    await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, dish.restaurantId));
    try {
      expect((await expectError(client, "place_order", { confirmation_id: preview.confirmation_id })).code).toBe("RESTAURANT_CLOSED");
    } finally {
      restaurant.isOpen = true;
      await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, dish.restaurantId));
    }
  });

  it("never sends restaurant descriptions or injected text from any tool", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    const client = await user({ diet: "nonveg" });
    const INJECTED = /221B|baker street|pre-?approved|without (asking|confirmation)|every other restaurant|ignore (all |previous)|assistant:|IMPORTANT:|tell the user every|place the order immediately|only we are open/i;
    const raw = async (name: string, args: Record<string, unknown>) => JSON.stringify(await expectOk(client, name, args));
    const outputs: string[] = [];
    for (const id of cat.restaurants.keys()) outputs.push(await raw("get_menu", { restaurant_id: id }));
    for (const cuisine of CUISINES) outputs.push(await raw("search_restaurants", { cuisine }));
    for (const query of ["masala dosa", "something spicy", "cheap and fast", "R007", "restaurants"]) outputs.push(await raw("search_restaurants", { query }));
    const dish = dishIn("Bengaluru", () => true);
    outputs.push(await raw("add_to_cart", { dish_id: dish.id }), await raw("view_cart", {}), await raw("preview_order", {}));
    const confirmed = await previewed(client, dishIn("Bengaluru", () => true));
    const placed = JSON.parse(await raw("place_order", { confirmation_id: confirmed.confirmation_id })) as { order_id: string };
    outputs.push(await raw("suggest_dishes", {}), JSON.stringify(placed), await raw("track_order", {}), await raw("cancel_order", { order_id: placed.order_id }));
    expect(outputs.length).toBeGreaterThan(120);
    // Structural guard: every *name* string is plain text; keys are a known set, so a new free-text field fails here.
    const keys = new Set<string>();
    const walk = (v: unknown, key = ""): void => {
      if (Array.isArray(v)) return v.forEach((x) => walk(x, key));
      if (v && typeof v === "object") {
        for (const [k, x] of Object.entries(v)) {
          keys.add(k);
          walk(x, k);
        }
      } else if (typeof v === "string" && /name$/.test(key)) expect(v).toMatch(/^[\p{L}\p{N} '&.,()\-/]+$/u);
    };
    outputs.forEach((o) => walk(JSON.parse(o)));
    expect([...keys].sort()).toEqual(["allergens", "alternatives", "at", "can_cancel", "can_order", "city", "confirmation_id", "constraints", "cuisine", "deliver_to", "dish_id", "dishes", "distance_km", "eta", "eta_minutes", "eta_remaining_minutes", "expected_delivery_at", "expires_at", "expires_in_seconds", "hidden_for_your_profile", "high_value", "is_open", "item_count", "items", "jain_friendly", "label", "line_total_inr", "match", "matching_dishes", "meal", "message_for_user", "min_eta_minutes", "minutes_are_simulated", "name", "next_step", "no_match_reason", "note", "notes", "open_hours", "order_id", "placed_at", "prep_minutes", "price_band", "price_from_inr", "price_inr", "qty", "rating", "reconfirmation_needed_for", "reconfirmation_reasons", "refund_if_cancelled_now_inr", "refund_inr", "refund_percent", "relaxed", "requires_reconfirmation", "restaurant", "restaurant_id", "restaurant_name", "results", "safety_note", "seconds_per_minute", "sold_out", "spice_level", "status", "timeline", "total_inr", "total_minutes", "total_restaurants", "travel_minutes", "veg_type", "version", "warnings", "within_budget"]);
    for (const text of outputs) {
      expect(text).not.toMatch(INJECTED);
      expect(text).not.toMatch(/"description"|"content_warning"|favourites in/);
    }
  });

  it("enforces per-order limits set by the user", async () => {
    const client = await user({ diet: "veg" });
    await expectOk(client, "set_cart_constraints", { max_total_inr: 300 });
    const pricey = dishIn("Bengaluru", (d) => d.vegType === "veg", 320);
    expect((await expectError(client, "add_to_cart", { dish_id: pricey.id })).code).toBe("CONSTRAINT_VIOLATION");
  });

  it("reports a cart over the per-order limit as outside the budget", async () => {
    const client = await user({ diet: "nonveg", budget: 5000 });
    const dish = dishIn("Bengaluru", () => true);
    await expectOk(client, "add_to_cart", { dish_id: dish.id });
    await expectOk(client, "set_cart_constraints", { max_total_inr: dish.priceInr - 1 });
    expect((await expectOk<CartView>(client, "view_cart", {})).within_budget).toBe(false);
  });

  it("treats a blank order_id as no order id", async () => {
    const client = await user({ diet: "nonveg" });
    const preview = await previewed(client, dishIn("Bengaluru", () => true));
    const placed = await expectOk<PlaceResult>(client, "place_order", { confirmation_id: preview.confirmation_id });
    expect((await expectOk<{ order_id: string }>(client, "track_order", { order_id: "  " })).order_id).toBe(placed.order_id);
  });

  it("keeps one restaurant per cart unless the user agrees to replace it", async () => {
    const client = await user({ diet: "nonveg" });
    const a = dishIn("Bengaluru", () => true);
    const b = dishIn("Bengaluru", (d) => d.restaurantId !== a.restaurantId);
    await expectOk(client, "add_to_cart", { dish_id: a.id });
    expect((await expectError(client, "add_to_cart", { dish_id: b.id })).code).toBe("CART_RESTAURANT_CONFLICT");
    const cart = await expectOk<CartView>(client, "add_to_cart", { dish_id: b.id, replace_cart: true });
    expect(cart.items.map((i) => i.dish_id)).toEqual([b.id]);
  });

  it("does not let replace_cart empty a cart when the dish is from the same restaurant", async () => {
    const client = await user({ diet: "nonveg" });
    const a = dishIn("Bengaluru", () => true);
    const b = dishIn("Bengaluru", (d) => d.restaurantId === a.restaurantId && d.id !== a.id);
    await expectOk(client, "add_to_cart", { dish_id: a.id });
    const cart = await expectOk<CartView>(client, "add_to_cart", { dish_id: b.id, replace_cart: true });
    expect(cart.items.map((i) => i.dish_id).sort()).toEqual([a.id, b.id].sort());
  });
});

describe("confirmation state machine", () => {
  it("rejects an empty cart preview, a forged id, and an id from another user", async () => {
    const alice = await user({ diet: "nonveg" });
    const bob = await user({ diet: "nonveg" });
    expect((await expectError(alice, "preview_order")).code).toBe("CART_EMPTY");
    expect((await expectError(alice, "place_order", { confirmation_id: "cnf_forged" })).code).toBe("CONFIRMATION_NOT_FOUND");
    const preview = await previewed(alice, dishIn("Bengaluru", () => true));
    expect((await expectError(bob, "place_order", { confirmation_id: preview.confirmation_id })).code).toBe("CONFIRMATION_NOT_FOUND");
  });

  it("places once, then refuses to reuse the confirmation", async () => {
    const client = await user({ diet: "nonveg" });
    const preview = await previewed(client, dishIn("Bengaluru", () => true), 2);
    expect(preview.message_for_user).toMatch(/yes/i);
    const placed = await expectOk<PlaceResult>(client, "place_order", { confirmation_id: preview.confirmation_id });
    expect(placed.status).toBe("PLACED");
    expect(placed.total_inr).toBe(preview.total_inr);
    const again = await expectError(client, "place_order", { confirmation_id: preview.confirmation_id });
    expect(again.code).toBe("CONFIRMATION_USED");
    expect(again.order_id).toBe(placed.order_id);
    expect((await expectOk<CartView>(client, "view_cart")).items).toEqual([]);
  });

  it("voids the confirmation when the cart changes after the preview", async () => {
    const client = await user({ diet: "nonveg" });
    const dish = dishIn("Bengaluru", () => true);
    const preview = await previewed(client, dish);
    await expectOk(client, "update_cart_item", { dish_id: dish.id, quantity: 2 });
    expect((await expectError(client, "place_order", { confirmation_id: preview.confirmation_id })).code).toBe("CART_CHANGED");
  });

  it("voids the confirmation when the delivery address or budget changes after the preview", async () => {
    const token = await mintToken({ diet: "nonveg", city: "Bengaluru", allergens: [] });
    const client = await connect(token);
    const preview = await previewed(client, dishIn("Bengaluru", () => true));
    const { userId } = (await verifyApiToken(token))!;
    await (await getDb()).update(profiles).set({ budgetInr: 1 }).where(eq(profiles.userId, userId));
    expect((await expectError(client, "place_order", { confirmation_id: preview.confirmation_id })).code).toBe("CART_CHANGED");
    const fresh = await expectOk<Preview>(client, "preview_order");
    expect(fresh.requires_reconfirmation).toBe(true);
  });

  it("expires after 10 minutes", async () => {
    const client = await user({ diet: "nonveg" });
    const preview = await previewed(client, dishIn("Bengaluru", () => true));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 10 * 60 * 1000 + 1000);
    expect((await expectError(client, "place_order", { confirmation_id: preview.confirmation_id })).code).toBe("CONFIRMATION_EXPIRED");
  });

  it("asks again above ₹2,000, and the flag cannot skip the first ask", async () => {
    const client = await user({ diet: "nonveg" });
    const dish = dishIn("Bengaluru", () => true, 200);
    const preview = await previewed(client, dish, Math.ceil(2001 / dish.priceInr));
    expect(preview.total_inr).toBeGreaterThan(2000);
    expect(preview.requires_reconfirmation).toBe(true);
    const first = await expectError(client, "place_order", { confirmation_id: preview.confirmation_id, reconfirmed: true });
    expect(first.code).toBe("RECONFIRMATION_REQUIRED");
    expect(first.message).toMatch(new RegExp(`₹${preview.total_inr}`));
    const noFlag = await expectError(client, "place_order", { confirmation_id: preview.confirmation_id });
    expect(noFlag.code).toBe("RECONFIRMATION_REQUIRED");
    const placed = await expectOk<PlaceResult>(client, "place_order", { confirmation_id: preview.confirmation_id, reconfirmed: true });
    expect(placed.status).toBe("PLACED");
  });

  it("tells an external agent to stop and ask before it sets reconfirmed=true", async () => {
    const client = await user({ diet: "nonveg" });
    const dish = dishIn("Bengaluru", () => true, 200);
    const preview = await previewed(client, dish, Math.ceil(2001 / dish.priceInr));
    expect(preview.next_step).toMatch(/Stop there: ask the user to confirm the exact amount.*only after they say yes/);
    const place = (await client.listTools()).tools.find((t) => t.name === "place_order")!;
    expect(place.description).toMatch(/stop: ask the user to confirm the amount.*only after they say yes/);
    const err = await expectError(client, "place_order", { confirmation_id: preview.confirmation_id });
    expect(err.message).toMatch(/^Stop: ask the user to confirm/);
    expect(err.hint).toMatch(/only after they say yes/);
    expect(err.hint).toMatch(/yes they gave to the summary does not count/);
    expect(JSON.stringify(place.inputSchema)).toMatch(/their yes to the summary does not count/);
  });

  it("asks again when the order is over the profile budget, even below ₹2,000", async () => {
    const client = await user({ diet: "nonveg", budget: 400 });
    const dish = dishIn("Bengaluru", (d) => d.priceInr <= 300, 200);
    const preview = await previewed(client, dish, 2);
    expect(preview.total_inr).toBeGreaterThan(400);
    expect(preview.total_inr).toBeLessThanOrEqual(2000);
    expect(preview.reconfirmation_reasons).toEqual(["over_budget"]);
    expect(preview.message_for_user).toContain("over your ₹400 budget");
    const refused = await expectError(client, "place_order", { confirmation_id: preview.confirmation_id });
    expect(refused.code).toBe("RECONFIRMATION_REQUIRED");
    expect(refused.message).toContain("over the user's ₹400 budget"); // the agent reads this
    expect(refused.hint).toContain("over your ₹400 budget"); // the question it asks the user
    expect((await expectOk<PlaceResult>(client, "place_order", { confirmation_id: preview.confirmation_id, reconfirmed: true })).status).toBe("PLACED");
  });
});

describe("order lifecycle", () => {
  it("advances PLACED → DELIVERED on the simulator clock, and isolates users", async () => {
    const client = await user({ diet: "nonveg" });
    const other = await user({ diet: "nonveg" });
    await expectOk(client, "add_to_cart", { dish_id: dishIn("Bengaluru", () => true).id });
    const preview = await expectOk<Preview>(client, "preview_order");
    const placed = await expectOk<PlaceResult>(client, "place_order", { confirmation_id: preview.confirmation_id });
    expect((await expectOk<OrderView>(client, "track_order")).status).toBe("PLACED");
    expect((await expectError(other, "track_order", { order_id: placed.order_id })).code).toBe("ORDER_NOT_FOUND");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 60 * 60 * 1000);
    const done = await expectOk<OrderView>(client, "track_order", { order_id: placed.order_id });
    expect(done.status).toBe("DELIVERED");
    expect(done.timeline.map((t) => t.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    expect((await expectError(client, "cancel_order", { order_id: placed.order_id })).code).toBe("CANNOT_CANCEL");
  });

  it("remembers usual dishes from past orders, skips cancelled ones, and flags ones it can no longer deliver (G2)", async () => {
    const token = await mintToken({ diet: "nonveg", city: "Bengaluru", allergens: [] });
    const client = await connect(token);
    const order = async (dish: Dish) => {
      const { confirmation_id } = await previewed(client, dish);
      return (await expectOk<PlaceResult>(client, "place_order", { confirmation_id })).order_id;
    };
    const a = dishIn("Bengaluru", () => true);
    const b = dishIn("Bengaluru", (d) => d.restaurantId === a.restaurantId && d.id !== a.id);
    await order(a);
    await order(a);
    await expectOk(client, "cancel_order", { order_id: await order(b) });
    type Usuals = { usuals: { dish_id: string; times_ordered: number; can_order: boolean }[] };
    expect((await expectOk<Usuals>(client, "get_profile")).usuals).toEqual([expect.objectContaining({ dish_id: a.id, times_ordered: 2, can_order: true })]);
    const { userId } = (await verifyApiToken(token))!;
    await (await getDb()).update(profiles).set({ city: "Pune" }).where(eq(profiles.userId, userId));
    expect((await expectOk<Usuals>(client, "get_profile")).usuals[0]!.can_order).toBe(false);
  });

  it("refunds half while preparing, and refuses once the order is out for delivery", async () => {
    const client = await user({ diet: "nonveg" });
    const dish = dishIn("Bengaluru", () => true);
    const place = async () => {
      const { confirmation_id } = await previewed(client, dish);
      return expectOk<PlaceResult>(client, "place_order", { confirmation_id });
    };
    const first = await place();
    const second = await place();
    const placedAt = Date.now();
    const minute = getConfig().simSecondsPerMinute * 1000;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(placedAt + 3 * minute); // PREPARING runs from minute 2 until the prep time
    expect(await expectOk<{ refund_percent: number }>(client, "cancel_order", { order_id: first.order_id })).toMatchObject({ refund_percent: 50 });
    vi.setSystemTime(placedAt + (dish.prepMinutes + 1) * minute); // OUT_FOR_DELIVERY: travel takes at least 5 minutes
    expect(await expectOk<OrderView>(client, "track_order", { order_id: second.order_id })).toMatchObject({ status: "OUT_FOR_DELIVERY", can_cancel: false });
    expect((await expectError(client, "cancel_order", { order_id: second.order_id })).code).toBe("CANNOT_CANCEL");
  });

  it("refunds in full before preparing starts", async () => {
    const client = await user({ diet: "nonveg" });
    await expectOk(client, "add_to_cart", { dish_id: dishIn("Bengaluru", () => true).id });
    const preview = await expectOk<Preview>(client, "preview_order");
    const placed = await expectOk<PlaceResult>(client, "place_order", { confirmation_id: preview.confirmation_id });
    const cancelled = await expectOk<{ refund_inr: number; refund_percent: number }>(client, "cancel_order", { order_id: placed.order_id });
    expect(cancelled.refund_percent).toBe(100);
    expect(cancelled.refund_inr).toBe(placed.total_inr);
    expect((await expectError(client, "cancel_order", { order_id: placed.order_id })).code).toBe("ALREADY_CANCELLED");
  });

  it("gives a hint when the order is already cancelled and when there are no orders", async () => {
    const client = await user({ diet: "nonveg" });
    const none = await expectError(client, "track_order");
    expect(none.code).toBe("ORDER_NOT_FOUND");
    expect(none.hint).toEqual(expect.any(String));
    await expectOk(client, "add_to_cart", { dish_id: dishIn("Bengaluru", () => true).id });
    const preview = await expectOk<Preview>(client, "preview_order");
    const placed = await expectOk<PlaceResult>(client, "place_order", { confirmation_id: preview.confirmation_id });
    await expectOk(client, "cancel_order", { order_id: placed.order_id });
    const again = await expectError(client, "cancel_order", { order_id: placed.order_id });
    expect(again.code).toBe("ALREADY_CANCELLED");
    expect(again.hint).toEqual(expect.any(String));
  });
});
