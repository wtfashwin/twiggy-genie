import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { setupDb } from "./helpers";

const BASE = "http://twiggy.test";
let cookie = "";

function req(path: string, method = "GET", body?: unknown): Request {
  return new Request(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", host: "twiggy.test", origin: BASE, cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const params = <T>(p: T) => ({ params: Promise.resolve(p) });

beforeAll(async () => {
  await setupDb();
  const { POST } = await import("@/app/api/auth/signup/route");
  const res = await POST(
    req("/api/auth/signup", "POST", {
      email: "rest@example.com",
      password: "a long password",
      profile: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 1000 },
    }),
  );
  cookie = res.headers.get("set-cookie")!.split(";")[0]!;
});

describe("REST commerce API", () => {
  it("searches, adds, previews, places, tracks over SSE, and cancels", async () => {
    const restaurants = await import("@/app/api/restaurants/route");
    const menu = await import("@/app/api/restaurants/[id]/menu/route");
    const items = await import("@/app/api/cart/items/route");
    const cart = await import("@/app/api/cart/route");
    const preview = await import("@/app/api/checkout/preview/route");
    const orders = await import("@/app/api/orders/route");
    const events = await import("@/app/api/orders/[id]/events/route");
    const cancel = await import("@/app/api/orders/[id]/cancel/route");

    const search = await restaurants.GET(req("/api/restaurants?q=dosa&max_price=300&veg=true"), params({}));
    expect(search.status).toBe(200);
    const found = (await search.json()) as { results: { restaurant_id: string; matching_dishes: { dish_id: string; price_inr: number; allergens: string[] }[] }[] };
    const dish = found.results[0]!.matching_dishes[0]!;
    expect(dish.price_inr).toBeLessThanOrEqual(300);
    expect(found.results.flatMap((r) => r.matching_dishes).every((d) => !d.allergens.includes("peanut"))).toBe(true);
    // An empty filter means "not set" (it used to become max_price=0 and match nothing); a fractional spice is a 400.
    const blank = (await (await restaurants.GET(req("/api/restaurants?q=dosa&max_price="), params({}))).json()) as { results: unknown[] };
    expect(blank.results.length).toBeGreaterThan(0);
    expect((await restaurants.GET(req("/api/restaurants?min_spice=2.5"), params({}))).status).toBe(400);

    const restaurantId = found.results[0]!.restaurant_id;
    const m = await menu.GET(req(`/api/restaurants/${restaurantId}/menu`), params({ id: restaurantId }));
    expect(m.status).toBe(200);

    const added = await items.POST(req("/api/cart/items", "POST", { dish_id: dish.dish_id, quantity: 2 }), params({}));
    expect(added.status).toBe(200);
    expect(((await (await cart.GET(req("/api/cart"), params({}))).json()) as { item_count: number }).item_count).toBe(2);

    const p = (await (await preview.POST(req("/api/checkout/preview", "POST"), params({}))).json()) as { confirmation_id: string };
    const forged = await orders.POST(req("/api/orders", "POST", { confirmation_id: "cnf_forged" }), params({}));
    expect(forged.status).toBe(404);
    const placed = await orders.POST(req("/api/orders", "POST", { confirmation_id: p.confirmation_id }), params({}));
    expect(placed.status).toBe(201);
    const { order_id } = (await placed.json()) as { order_id: string };

    const sse = await events.GET(req(`/api/orders/${order_id}/events`), params({ id: order_id }));
    expect(sse.headers.get("content-type")).toBe("text/event-stream");
    const reader = sse.body!.getReader();
    let text = "";
    while (!text.includes("event: status")) text += new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    expect(text).toContain('"status":"PLACED"');

    const cancelled = await cancel.POST(req(`/api/orders/${order_id}/cancel`, "POST", { reason: "changed my mind" }), params({ id: order_id }));
    expect(await cancelled.json()).toMatchObject({ status: "CANCELLED", refund_percent: 100 });
    const missing = await events.GET(req("/api/orders/ord_nope/events"), params({ id: "ord_nope" }));
    expect(missing.status).toBe(404);
  });

  it("answers 401 without a session", async () => {
    const cartRoute = await import("@/app/api/cart/route");
    const saved = cookie;
    cookie = "";
    expect((await cartRoute.GET(req("/api/cart"), params({}))).status).toBe(401);
    cookie = saved;
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("suggestions over REST", () => {
  it("suggests safe dishes for the India hour and ignores a client hour", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    // 02:30 UTC is 08:00 in India; a client hour of 23 must not win.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T02:30:00Z") });
    const { GET } = await import("@/app/api/suggestions/route");
    const res = await GET(req("/api/suggestions?hour=23"), params({}));
    vi.useRealTimers();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { meal: string; dishes: { price_inr: number; allergens: string[]; veg_type: string }[] };
    expect(body.meal).toBe("breakfast");
    expect(body.dishes.length).toBeGreaterThan(0);
    for (const d of body.dishes) expect([d.veg_type, d.allergens.includes("peanut"), d.price_inr <= 1000]).toEqual(["veg", false, true]);
    for (const any of ["?hour=24", "?hour=", ""]) expect((await GET(req(`/api/suggestions${any}`), params({}))).status).toBe(200);
  });
});

describe("cart on a cold server", () => {
  // A fresh process has no catalogue yet. Loading it inside a transaction would need a second
  // connection, and PGlite has one, so the request would wait forever.
  it("serves the cart, a preview and a clear before the catalogue is loaded", async () => {
    const cart = await import("@/app/api/cart/route");
    const items = await import("@/app/api/cart/items/route");
    const preview = await import("@/app/api/checkout/preview/route");
    const { GET: suggest } = await import("@/app/api/suggestions/route");
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    const [dish] = ((await (await suggest(req("/api/suggestions?hour=13"), params({}))).json()) as { dishes: { dish_id: string }[] }).dishes;
    const add = await items.POST(req("/api/cart/items", "POST", { dish_id: dish!.dish_id, replace_cart: true }), params({}));
    expect(add.status).toBe(200);
    const calls = [
      () => cart.GET(req("/api/cart"), params({})),
      () => preview.POST(req("/api/checkout/preview", "POST"), params({})),
      () => cart.DELETE(req("/api/cart", "DELETE"), params({})),
    ];
    for (const call of calls) {
      globalThis.__twiggyCatalogue = undefined;
      expect((await call()).status).toBe(200);
    }
  }, 10_000);
});

describe("cart row", () => {
  // Signup creates the row and lockCart only selects it; the insert fallback covers a row that is missing.
  it("is read as an empty cart and created again on the first cart write when it is missing", async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/server/db/client");
    await (await getDb()).execute(sql`delete from carts where user_id = (select id from users where email = 'rest@example.com')`);
    const cart = await import("@/app/api/cart/route");
    const items = await import("@/app/api/cart/items/route");
    const { GET: suggest } = await import("@/app/api/suggestions/route");
    const empty = await cart.GET(req("/api/cart"), params({}));
    expect(empty.status).toBe(200);
    expect(((await empty.json()) as { items: unknown[] }).items).toEqual([]);
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    const [dish] = ((await (await suggest(req("/api/suggestions?hour=13"), params({}))).json()) as { dishes: { dish_id: string }[] }).dishes;
    const add = await items.POST(req("/api/cart/items", "POST", { dish_id: dish!.dish_id }), params({}));
    expect(add.status).toBe(200);
    expect(((await add.json()) as { items: { dish_id: string }[] }).items.map((i) => i.dish_id)).toEqual([dish!.dish_id]);
  });
});
