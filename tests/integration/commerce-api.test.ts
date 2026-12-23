import type { Client } from "@modelcontextprotocol/client";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { getConfig } from "@/server/config";
import { getDb } from "@/server/db/client";

import { connect, expectError, expectOk, mintToken, setupDb } from "./helpers";

const BASE = "http://twiggy.test";
let cookie = "";
let mcp: Client;

function req(path: string, method = "GET", body?: unknown): Request {
  return new Request(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", host: "twiggy.test", origin: BASE, cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const params = <T>(p: T) => ({ params: Promise.resolve(p) });

interface Hit {
  restaurant_id: string;
  price_band: number;
  matching_dishes: { dish_id: string; allergens: string[] }[];
}
interface Found {
  results: Hit[];
  notes: string[];
}

async function restSearch(query: string): Promise<Response> {
  const { GET } = await import("@/app/api/restaurants/route");
  return GET(req(`/api/restaurants${query}`), params({}));
}

beforeAll(async () => {
  await setupDb();
  const profile = { diet: "nonveg", allergens: ["peanut"], city: "Bengaluru" };
  const { POST } = await import("@/app/api/auth/signup/route");
  const res = await POST(req("/api/auth/signup", "POST", { email: "m2api@example.com", password: "a long password", profile }));
  cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  mcp = await connect(await mintToken(profile));
});

describe("search over REST and MCP", () => {
  it("REST and MCP search return the same restaurants in the same order for every filter mix", async () => {
    const mixes: Record<string, string | number | boolean>[] = [
      {},
      { veg: true },
      { cuisine: "South Indian", max_price: 250 },
      { min_rating: 4, sort: "rating" },
      { max_eta_minutes: 40, sort: "eta" },
      { max_price_band: 2, sort: "price" },
      { q: "biryani", jain: false, min_spice: 2, limit: 3 },
      { max_spice: 1, veg: true, max_price_band: 3, limit: 20 },
    ];
    let nonEmpty = 0;
    for (const mix of mixes) {
      const qs = "?" + new URLSearchParams(Object.entries(mix).map(([k, v]) => [k, String(v)])).toString();
      const rest = (await (await restSearch(mix && Object.keys(mix).length ? qs : "")).json()) as Found;
      const { q, ...others } = mix;
      const viaMcp = await expectOk<Found>(mcp, "search_restaurants", { ...others, ...(q === undefined ? {} : { query: q }) });
      nonEmpty += rest.results.length > 0 ? 1 : 0;
      expect(viaMcp.results.map((h) => h.restaurant_id)).toEqual(rest.results.map((h) => h.restaurant_id));
      expect(viaMcp.results.map((h) => h.matching_dishes.map((d) => d.dish_id))).toEqual(rest.results.map((h) => h.matching_dishes.map((d) => d.dish_id)));
      // A signed-up user sits at the sample address and is told so; a token user is not.
      expect(viaMcp.notes).toEqual(rest.notes.filter((n) => !n.startsWith("Distances and times are from the sample address")));
    }
    expect(nonEmpty).toBeGreaterThanOrEqual(6);
  });

  it("REST refuses an unknown query key and names it", async () => {
    const res = await restSearch("?max_prize=300");
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string; hint?: string } };
    expect(body.error.code).toBe("INVALID_INPUT");
    expect(body.error.message).toContain("max_prize");
    expect(body.error.hint).toContain("max_price");
    expect((await restSearch("?q=dosa&veg=true")).status).toBe(200);
  });

  it("REST refuses inherited object keys as unknown", async () => {
    for (const key of ["constructor", "toString", "__proto__"]) {
      const res = await restSearch(`?${key}=1`);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { message: string } }).error.message).toContain(key);
    }
  });

  it("REST exclude_allergens keeps the MCP limits", async () => {
    expect((await restSearch(`?exclude_allergens=${Array(11).fill("soy").join(",")}`)).status).toBe(400);
    expect((await restSearch(`?exclude_allergens=${"x".repeat(31)}`)).status).toBe(400);
  });

  it("REST exclude_allergens leaves out dishes with that allergen", async () => {
    const all = (await (await restSearch("?limit=20")).json()) as Found;
    const withDairy = all.results.flatMap((h) => h.matching_dishes).filter((d) => d.allergens.includes("dairy"));
    expect(withDairy.length).toBeGreaterThan(0);
    const res = await restSearch("?limit=20&exclude_allergens=dairy,%20soy");
    expect(res.status).toBe(200);
    const dishes = ((await res.json()) as Found).results.flatMap((h) => h.matching_dishes);
    expect(dishes.length).toBeGreaterThan(0);
    expect(dishes.some((d) => d.allergens.includes("dairy") || d.allergens.includes("soy"))).toBe(false);
    // Added to the profile's peanut, never instead of it.
    expect(dishes.some((d) => d.allergens.includes("peanut"))).toBe(false);
  });
});

interface Placed {
  order_id: string;
  eta_minutes: number;
  placed_at: string;
}
interface Tracked extends Placed {
  status: string;
  expected_delivery_at?: string;
  cancelled_at?: string;
}

/** Puts one open Bengaluru dish in the MCP user's cart, previews and places it. */
async function placeViaMcp(): Promise<Placed> {
  const found = await expectOk<Found>(mcp, "search_restaurants", { query: "dosa", limit: 1 });
  await expectOk(mcp, "add_to_cart", { dish_id: found.results[0]!.matching_dishes[0]!.dish_id, replace_cart: true });
  const preview = await expectOk<{ confirmation_id: string }>(mcp, "preview_order");
  return expectOk<Placed>(mcp, "place_order", { confirmation_id: preview.confirmation_id });
}

/** Places one order as the REST (cookie) user. */
async function placeViaRest(): Promise<Placed> {
  const found = (await (await restSearch("?q=dosa&limit=1")).json()) as Found;
  const { POST: addItem } = await import("@/app/api/cart/items/route");
  await addItem(req("/api/cart/items", "POST", { dish_id: found.results[0]!.matching_dishes[0]!.dish_id, replace_cart: true }), params({}));
  const { POST: preview } = await import("@/app/api/checkout/preview/route");
  const { confirmation_id } = (await (await preview(req("/api/checkout/preview", "POST"), params({}))).json()) as { confirmation_id: string };
  const { POST: place } = await import("@/app/api/orders/route");
  return (await (await place(req("/api/orders", "POST", { confirmation_id }), params({}))).json()) as Placed;
}

describe("order view", () => {
  it("track_order and GET /api/orders/[id] carry eta_minutes and expected_delivery_at equal to the placement quote", async () => {
    const msPerMinute = getConfig().simSecondsPerMinute * 1000;
    const placed = await placeViaMcp();
    const tracked = await expectOk<Tracked>(mcp, "track_order", { order_id: placed.order_id });
    expect(tracked.eta_minutes).toBe(placed.eta_minutes);
    expect(Date.parse(tracked.expected_delivery_at!) - Date.parse(tracked.placed_at)).toBe(placed.eta_minutes * msPerMinute);

    // The same over REST, for a second user.
    const found = (await (await restSearch("?q=dosa&limit=1")).json()) as Found;
    const { POST: addItem } = await import("@/app/api/cart/items/route");
    await addItem(req("/api/cart/items", "POST", { dish_id: found.results[0]!.matching_dishes[0]!.dish_id }), params({}));
    const { POST: preview } = await import("@/app/api/checkout/preview/route");
    const { confirmation_id } = (await (await preview(req("/api/checkout/preview", "POST"), params({}))).json()) as { confirmation_id: string };
    const { POST: place } = await import("@/app/api/orders/route");
    const restPlaced = (await (await place(req("/api/orders", "POST", { confirmation_id }), params({}))).json()) as Placed;
    const { GET: getOrder } = await import("@/app/api/orders/[id]/route");
    const view = (await (await getOrder(req(`/api/orders/${restPlaced.order_id}`), params({ id: restPlaced.order_id }))).json()) as Tracked;
    expect(view.eta_minutes).toBe(restPlaced.eta_minutes);
    expect(Date.parse(view.expected_delivery_at!) - Date.parse(view.placed_at)).toBe(restPlaced.eta_minutes * msPerMinute);

    // A cancelled order keeps its quote and no longer has an expected delivery time.
    await expectOk(mcp, "cancel_order", { order_id: placed.order_id });
    const cancelled = await expectOk<Tracked>(mcp, "track_order", { order_id: placed.order_id });
    expect(cancelled.status).toBe("CANCELLED");
    expect(cancelled.eta_minutes).toBe(placed.eta_minutes);
    expect(cancelled).not.toHaveProperty("expected_delivery_at");
  });

  it("track_order, and REST say the minutes are simulated and give the pace", async () => {
    const placed = await placeViaMcp();
    const tracked = await expectOk<Tracked & { minutes_are_simulated?: boolean; seconds_per_minute?: number }>(mcp, "track_order", { order_id: placed.order_id });
    expect(tracked.minutes_are_simulated).toBe(true);
    expect(tracked.seconds_per_minute).toBe(getConfig().simSecondsPerMinute);
    const { GET: getOrder } = await import("@/app/api/orders/[id]/route");
    const restPlaced = await placeViaRest();
    const view = (await (await getOrder(req(`/api/orders/${restPlaced.order_id}`), params({ id: restPlaced.order_id }))).json()) as typeof tracked;
    expect(view.minutes_are_simulated).toBe(true);
    expect(view.seconds_per_minute).toBe(getConfig().simSecondsPerMinute);
  });

  it("a cancelled order has no expected_delivery_at on track_order, REST and the stream", async () => {
    const placed = await placeViaRest();
    const { POST: cancel } = await import("@/app/api/orders/[id]/cancel/route");
    expect((await cancel(req(`/api/orders/${placed.order_id}/cancel`, "POST", {}), params({ id: placed.order_id }))).status).toBe(200);
    const { GET: getOrder } = await import("@/app/api/orders/[id]/route");
    const view = (await (await getOrder(req(`/api/orders/${placed.order_id}`), params({ id: placed.order_id }))).json()) as Tracked;
    expect(view.status).toBe("CANCELLED");
    expect(view).not.toHaveProperty("expected_delivery_at");
    const { GET: events } = await import("@/app/api/orders/[id]/events/route");
    const body = await (await events(req(`/api/orders/${placed.order_id}/events`), params({ id: placed.order_id }))).text();
    expect(body).toContain('"status":"CANCELLED"');
    expect(body).not.toContain("expected_delivery_at");
  });

  it("place_order and track_order say minutes are simulated and how long one lasts", async () => {
    const { tools } = await mcp.listTools();
    const seconds = String(getConfig().simSecondsPerMinute);
    for (const name of ["place_order", "track_order"]) {
      const description = tools.find((t) => t.name === name)!.description!;
      expect(description).toContain("simulated");
      expect(description).toContain(`${seconds} real second`);
    }
  });
});

describe("add_to_cart restaurant_id", () => {
  it("a restaurant_id that does not own the dish is refused with DISH_NOT_FOUND; the right one works", async () => {
    const found = await expectOk<Found>(mcp, "search_restaurants", { query: "dosa", limit: 1 });
    const hit = found.results[0]!;
    const dish_id = hit.matching_dishes[0]!.dish_id;
    const other = hit.restaurant_id === "R013" ? "R001" : "R013";
    const err = await expectError(mcp, "add_to_cart", { dish_id, restaurant_id: other, replace_cart: true });
    expect(err.code).toBe("DISH_NOT_FOUND");
    expect(err.message).toContain(other);
    await expectOk(mcp, "add_to_cart", { dish_id, restaurant_id: hit.restaurant_id, replace_cart: true });
    const { POST: addItem } = await import("@/app/api/cart/items/route");
    const res = await addItem(req("/api/cart/items", "POST", { dish_id, restaurant_id: other }), params({}));
    expect(res.status).toBe(404);
  });
});

describe("quantity limit", () => {
  it("over-limit quantity returns a structured QUANTITY_LIMIT on MCP and REST", async () => {
    const limit = getConfig().rules.maxQtyPerLine;
    const found = await expectOk<Found>(mcp, "search_restaurants", { query: "dosa", limit: 1 });
    const dishId = found.results[0]!.matching_dishes[0]!.dish_id;
    await expectOk(mcp, "add_to_cart", { dish_id: dishId, replace_cart: true });

    const tooMany = await expectError(mcp, "add_to_cart", { dish_id: dishId, quantity: limit + 1 });
    expect(tooMany.code).toBe("QUANTITY_LIMIT");
    expect(tooMany.message).toContain(String(limit));
    expect(tooMany.hint).toContain(String(limit));
    const tooManyUpdate = await expectError(mcp, "update_cart_item", { dish_id: dishId, quantity: limit + 1 });
    expect(tooManyUpdate.code).toBe("QUANTITY_LIMIT");
    expect(tooManyUpdate.message).toContain(String(limit));
    expect(tooManyUpdate.hint).toContain(String(limit));
    // Type and minimum checks stay in the schema.
    expect((await mcp.callTool({ name: "add_to_cart", arguments: { dish_id: dishId, quantity: 0 } })).isError).toBe(true);

    const tools = (await mcp.listTools()).tools;
    for (const name of ["add_to_cart", "update_cart_item"]) {
      expect(tools.find((t) => t.name === name)!.description).toContain(`${limit} of one dish`);
    }

    const restFound = (await (await restSearch("?q=dosa&limit=1")).json()) as Found;
    const restDish = restFound.results[0]!.matching_dishes[0]!.dish_id;
    const { POST: addItem } = await import("@/app/api/cart/items/route");
    const res = await addItem(req("/api/cart/items", "POST", { dish_id: restDish, quantity: limit + 1 }), params({}));
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: { code: string; message: string; hint?: string } };
    expect(body.error.code).toBe("QUANTITY_LIMIT");
    expect(body.error.message).toContain(String(limit));
    expect(body.error.hint).toContain(String(limit));
  });
});

describe("stock lookup", () => {
  it("stock lookup binds one array, not one parameter per dish", async () => {
    const db = (await getDb()) as unknown as { $client: { query: (...a: unknown[]) => Promise<unknown> } };
    const query = vi.spyOn(db.$client, "query");
    await expectOk(mcp, "search_restaurants", { limit: 20 });
    // Both drivers get (sql or { text }, values).
    const reads = query.mock.calls.filter(([q]) => (typeof q === "string" ? q : ((q as { text?: string })?.text ?? "")).includes("sold_out_dishes"));
    query.mockRestore();
    expect(reads).toHaveLength(1);
    const values = (reads[0] as [unknown, unknown[]])[1];
    expect(values).toHaveLength(1);
    expect(Array.isArray(values[0])).toBe(true);
    expect((values[0] as unknown[]).length).toBeGreaterThan(100);
  });
});

describe("tool descriptions", () => {
  it("say is_open decides, open_hours is information, and the cart quote is the longest prep plus travel", async () => {
    const tools = (await mcp.listTools()).tools;
    const text = (name: string) => tools.find((t) => t.name === name)!.description!;
    for (const name of ["search_restaurants", "get_menu"]) {
      expect(text(name), name).toContain("is_open decides");
      expect(text(name), name).toContain("open_hours is for information only");
    }
    for (const name of ["view_cart", "preview_order"]) {
      expect(text(name), name).toContain("longest prep time in the cart plus travel");
    }
    expect(text("search_restaurants")).toContain("one dish");
    const search = tools.find((t) => t.name === "search_restaurants")!;
    const card = JSON.stringify(search.outputSchema);
    expect(card).toContain("for information only");
  });
});

interface MenuDish {
  dish_id: string;
  name: string;
  price_inr: number;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  rating: number;
  prep_minutes: number;
  eta_minutes: number;
  sold_out: boolean;
}
interface Menu {
  restaurant: { restaurant_id: string; is_open: boolean; can_order: boolean; travel_minutes: number };
  dishes: MenuDish[];
  notes: string[];
}

describe("ETA and menus", () => {
  it("one dish gets one ETA in search, menu, cart, preview, place and track", async () => {
    const found = await expectOk<Found & { results: { restaurant_id: string; matching_dishes: { dish_id: string; eta_minutes: number }[] }[] }>(mcp, "search_restaurants", { query: "dosa", limit: 1 });
    const hit = found.results[0]!;
    const dish = hit.matching_dishes[0]!;
    const menu = await expectOk<Menu>(mcp, "get_menu", { restaurant_id: hit.restaurant_id });
    expect(menu.dishes.find((d) => d.dish_id === dish.dish_id)!.eta_minutes).toBe(dish.eta_minutes);
    const cart = await expectOk<{ eta: { total_minutes: number } }>(mcp, "add_to_cart", { dish_id: dish.dish_id, replace_cart: true });
    expect(cart.eta.total_minutes).toBe(dish.eta_minutes);
    const preview = await expectOk<{ confirmation_id: string; eta: { total_minutes: number } }>(mcp, "preview_order");
    expect(preview.eta.total_minutes).toBe(dish.eta_minutes);
    const placed = await expectOk<Placed>(mcp, "place_order", { confirmation_id: preview.confirmation_id });
    expect(placed.eta_minutes).toBe(dish.eta_minutes);
    expect((await expectOk<Tracked>(mcp, "track_order", { order_id: placed.order_id })).eta_minutes).toBe(dish.eta_minutes);
  });

  it("get_menu returns every dataset dish field", async () => {
    const { getCatalogue } = await import("@/server/services/catalogue");
    const cat = await getCatalogue();
    const menu = await expectOk<Menu>(mcp, "get_menu", { restaurant_id: "R001" });
    expect(menu.dishes.length).toBeGreaterThan(0);
    for (const d of menu.dishes) {
      const row = cat.dishes.get(d.dish_id)!;
      expect(row.restaurantId).toBe("R001");
      expect(d).toMatchObject({
        name: row.name,
        veg_type: row.vegType,
        jain_friendly: row.jainFriendly,
        spice_level: row.spiceLevel,
        allergens: row.allergens,
        price_inr: row.priceInr,
        prep_minutes: row.prepMinutes,
        rating: row.rating,
        sold_out: false,
      });
      expect(d.eta_minutes).toBeGreaterThanOrEqual(d.prep_minutes + menu.restaurant.travel_minutes);
    }
  });

  it("get_menu of a closed restaurant works with is_open false, can_order false and a note", async () => {
    const { getCatalogue } = await import("@/server/services/catalogue");
    const cat = await getCatalogue();
    const closed = (cat.restaurantsByCity.get("Bengaluru") ?? []).find((r) => !r.isOpen)!;
    const menu = await expectOk<Menu>(mcp, "get_menu", { restaurant_id: closed.id });
    expect(menu.restaurant.is_open).toBe(false);
    expect(menu.restaurant.can_order).toBe(false);
    expect(menu.dishes.length).toBeGreaterThan(0);
    expect(menu.notes.join(" ")).toMatch(/closed/i);
  });
});

describe("request validation and delivery-time wording", () => {
  it("place_order says the minutes are simulated and how long one lasts", async () => {
    const placed = await placeViaMcp();
    const out = placed as Placed & { minutes_are_simulated?: boolean; seconds_per_minute?: number; message_for_user: string };
    expect(out.minutes_are_simulated).toBe(true);
    expect(out.seconds_per_minute).toBe(getConfig().simSecondsPerMinute);
    expect(out.message_for_user).toContain("simulated");
  });

  it("MCP search lists only real filters and ignores an extra key such as q", async () => {
    // Every agent reads tools/list, so a field that exists only to be refused would cost them all.
    const search = (await mcp.listTools()).tools.find((t) => t.name === "search_restaurants")!;
    expect(Object.keys(search.inputSchema.properties ?? {})).not.toContain("q");
    const found = await expectOk<Found>(mcp, "search_restaurants", { q: "x", query: "dosa", limit: 1 });
    expect(found.results.length).toBe(1);
  });

  it("REST bodies refuse an unknown key by name and still work without it", async () => {
    const { POST: addItem } = await import("@/app/api/cart/items/route");
    const { PATCH: patch } = await import("@/app/api/cart/items/[dishId]/route");
    const { POST: place } = await import("@/app/api/orders/route");
    const { POST: cancel } = await import("@/app/api/orders/[id]/cancel/route");
    const found = (await (await restSearch("?q=dosa&limit=1")).json()) as Found;
    const dish_id = found.results[0]!.matching_dishes[0]!.dish_id;
    const refused = [
      await addItem(req("/api/cart/items", "POST", { dish_id, quantty: 2 }), params({})),
      await patch(req(`/api/cart/items/${dish_id}`, "PATCH", { quantity: 1, x: 1 }), params({ dishId: dish_id })),
      await place(req("/api/orders", "POST", { confirmation_id: "cnf_x", reconfirm: true }), params({})),
      await cancel(req("/api/orders/ord_x/cancel", "POST", { reson: "late" }), params({ id: "ord_x" })),
    ];
    for (const res of refused) {
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("INVALID_INPUT");
    }
    expect((await addItem(req("/api/cart/items", "POST", { dish_id, replace_cart: true }), params({}))).status).toBe(200);
  });

  it("a cookie write with no Origin is refused as FORBIDDEN, not as signed out", async () => {
    const { PUT } = await import("@/app/api/profile/route");
    const bare = new Request(`${BASE}/api/profile`, { method: "PUT", headers: { "content-type": "application/json", host: "twiggy.test", cookie }, body: "{}" });
    const res = await PUT(bare, params({}));
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("FORBIDDEN");
    expect(body.error.message).toContain("Twiggy site");
    const signedOut = new Request(`${BASE}/api/profile`, { method: "PUT", headers: { "content-type": "application/json", host: "twiggy.test" }, body: "{}" });
    expect((await PUT(signedOut, params({}))).status).toBe(401);
  });
});
