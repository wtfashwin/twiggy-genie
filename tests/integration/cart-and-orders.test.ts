import type { Client } from "@modelcontextprotocol/client";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { Catalogue, Dish } from "@/core/catalogue";
import type { CartView, CancelResult, OrderView, PlaceResult, Preview } from "@/core/schemas";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { profiles, restaurants, soldOutDishes } from "@/server/db/schema";
import { getCatalogue } from "@/server/services/catalogue";
import { setDishStock } from "@/server/services/stock";
import { verifyApiToken } from "@/server/services/tokens";

import { connect, expectError, expectOk, mintToken, setupDb } from "./helpers";

let cat: Catalogue;
const closedNow: { isOpen: boolean }[] = [];
const reopenInDb: string[] = [];

beforeAll(async () => {
  await setupDb();
  cat = await getCatalogue();
});

afterEach(async () => {
  vi.useRealTimers();
  for (const r of closedNow.splice(0)) r.isOpen = true;
  for (const id of reopenInDb.splice(0)) await (await getDb()).update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, id));
  await (await getDb()).delete(soldOutDishes);
});

/** An open Bengaluru dish matching a predicate, in id order. */
function dishIn(pred: (d: Dish) => boolean, skip = 0): Dish {
  const found = [...cat.dishes.values()]
    .filter((d) => {
      const r = cat.restaurants.get(d.restaurantId)!;
      return r.city === "Bengaluru" && r.isOpen && pred(d);
    })
    .sort((a, b) => a.id.localeCompare(b.id))[skip];
  if (!found) throw new Error("no dish matches");
  return found;
}

function close(dish: Dish): void {
  const restaurant = cat.restaurants.get(dish.restaurantId) as { isOpen: boolean };
  restaurant.isOpen = false;
  closedNow.push(restaurant);
}

/** Closes in the catalogue and in the database, as a real closing is: place_order reads the database flag. */
async function closeEverywhere(dish: Dish): Promise<void> {
  close(dish);
  await (await getDb()).update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, dish.restaurantId));
  reopenInDb.push(dish.restaurantId);
}

async function signedIn(diet: string): Promise<{ client: Client; userId: string }> {
  const token = await mintToken({ diet, city: "Bengaluru", allergens: [] });
  return { client: await connect(token), userId: (await verifyApiToken(token))!.userId };
}

const CLOSED_HINT = "Use search_restaurants to find an open restaurant serving something similar.";
const closedMessage = (name: string) => `${name} is closed right now and cannot take orders.`;

describe("closed restaurants", () => {
  it("a closed restaurant beats an unsafe dish at add and at a quantity increase", async () => {
    // A vegetarian user and an egg dish: unsafe, so the diet refusal would come first if closed were not checked first.
    const { client } = await signedIn("veg");
    const egg = dishIn((d) => d.vegType === "egg");
    close(egg);
    expect((await expectError(client, "add_to_cart", { dish_id: egg.id })).code).toBe("RESTAURANT_CLOSED");

    // A dish in the cart that a later diet change makes unsafe, in a restaurant that then closes.
    const { client: other, userId } = await signedIn("veg");
    const notJain = dishIn((d) => d.vegType === "veg" && !d.jainFriendly);
    await expectOk(other, "add_to_cart", { dish_id: notJain.id });
    await (await getDb()).update(profiles).set({ diet: "jain" }).where(eq(profiles.userId, userId));
    expect((await expectError(other, "update_cart_item", { dish_id: notJain.id, quantity: 2 })).code).toBe("DIET_CONFLICT");
    close(notJain);
    expect((await expectError(other, "update_cart_item", { dish_id: notJain.id, quantity: 2 })).code).toBe("RESTAURANT_CLOSED");
  });

  it("a closed restaurant is refused with replace_cart=true as well", async () => {
    const { client } = await signedIn("nonveg");
    await expectOk(client, "add_to_cart", { dish_id: dishIn(() => true).id });
    const target = dishIn((d) => d.restaurantId !== dishIn(() => true).restaurantId);
    close(target);
    const err = await expectError(client, "add_to_cart", { dish_id: target.id, replace_cart: true });
    expect(err.code).toBe("RESTAURANT_CLOSED");
    expect((await expectOk<CartView>(client, "view_cart")).item_count).toBe(1);
  });

  it("preview_order refuses a cart whose restaurant closed after the dish was added", async () => {
    const { client } = await signedIn("nonveg");
    const dish = dishIn(() => true);
    await expectOk(client, "add_to_cart", { dish_id: dish.id });
    close(dish);
    const err = await expectError(client, "preview_order");
    expect(err.code).toBe("RESTAURANT_CLOSED");
    const view = await expectOk<CartView>(client, "view_cart");
    expect(view.notes[0]).toContain(closedMessage(cat.restaurants.get(dish.restaurantId)!.name));
    expect(view.restaurant?.can_order).toBe(false);
  });

  it("place_order gives RESTAURANT_CLOSED even when a dish is also sold out", async () => {
    const { client } = await signedIn("nonveg");
    const dish = dishIn(() => true);
    await expectOk(client, "add_to_cart", { dish_id: dish.id });
    const preview = await expectOk<Preview>(client, "preview_order");
    await closeEverywhere(dish);
    await setDishStock({ dishId: dish.id, soldOut: true });
    expect((await expectError(client, "place_order", { confirmation_id: preview.confirmation_id })).code).toBe("RESTAURANT_CLOSED");
  });

  it("add, preview and place give the same closed code, message and hint", async () => {
    const { client } = await signedIn("nonveg");
    const dish = dishIn(() => true);
    const name = cat.restaurants.get(dish.restaurantId)!.name;
    await expectOk(client, "add_to_cart", { dish_id: dish.id });
    const { confirmation_id } = await expectOk<Preview>(client, "preview_order");
    await closeEverywhere(dish);
    const add = await expectError(client, "add_to_cart", { dish_id: dish.id });
    const preview = await expectError(client, "preview_order");
    const place = await expectError(client, "place_order", { confirmation_id });
    for (const err of [add, preview, place]) {
      expect(err.code).toBe("RESTAURANT_CLOSED");
      expect(err.message).toBe(closedMessage(name));
      expect(err.hint).toBe(CLOSED_HINT);
    }
  });
});

describe("cart totals", () => {
  it("cart total equals price times quantity after every add, change and remove", async () => {
    const { client } = await signedIn("nonveg");
    const a = dishIn(() => true);
    const b = dishIn((d) => d.restaurantId === a.restaurantId && d.id !== a.id);
    const expected = (lines: [Dish, number][]) => lines.reduce((sum, [d, q]) => sum + d.priceInr * q, 0);
    const check = (view: CartView, lines: [Dish, number][]) => {
      expect(view.total_inr).toBe(expected(lines));
      expect(view.items.map((i) => i.line_total_inr)).toEqual(lines.map(([d, q]) => d.priceInr * q));
      expect(view.item_count).toBe(lines.reduce((n, [, q]) => n + q, 0));
    };
    check(await expectOk<CartView>(client, "add_to_cart", { dish_id: a.id, quantity: 2 }), [[a, 2]]);
    check(await expectOk<CartView>(client, "add_to_cart", { dish_id: a.id, quantity: 3 }), [[a, 5]]);
    check(await expectOk<CartView>(client, "add_to_cart", { dish_id: b.id, quantity: 4 }), [[a, 5], [b, 4]]);
    check(await expectOk<CartView>(client, "update_cart_item", { dish_id: a.id, quantity: 1 }), [[a, 1], [b, 4]]);
    check(await expectOk<CartView>(client, "update_cart_item", { dish_id: a.id, quantity: 0 }), [[b, 4]]);
    check(await expectOk<CartView>(client, "view_cart"), [[b, 4]]);
    const last = await expectOk<CartView>(client, "update_cart_item", { dish_id: b.id, quantity: 0 });
    expect(last.total_inr).toBe(0);
    expect(last.items).toEqual([]);
  });
});

describe("cancel and refund", () => {
  const BASE = "http://twiggy.test";
  const params = <T>(p: T) => ({ params: Promise.resolve(p) });

  /** A signed-up REST user, as a function that serves a request with the user's cookie. */
  async function restUser() {
    const email = `refund-${Math.random().toString(36).slice(2)}@example.com`;
    const { POST } = await import("@/app/api/auth/signup/route");
    const signup = await POST(
      new Request(`${BASE}/api/auth/signup`, {
        method: "POST",
        headers: { "content-type": "application/json", host: "twiggy.test", origin: BASE },
        body: JSON.stringify({ email, password: "a long password", profile: { diet: "nonveg", allergens: [], city: "Bengaluru" } }),
      }),
    );
    const cookie = signup.headers.get("set-cookie")!.split(";")[0]!;
    return (path: string, method = "GET", body?: unknown) =>
      new Request(`${BASE}${path}`, {
        method,
        headers: { "content-type": "application/json", host: "twiggy.test", origin: BASE, cookie },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
  }

  interface Surface {
    place(dish: Dish, quantity: number): Promise<PlaceResult>;
    cancel(orderId: string): Promise<{ ok: true; data: CancelResult } | { ok: false; code: string; details?: { refund_inr?: number } }>;
    track(orderId: string): Promise<OrderView>;
  }

  async function mcpSurface(): Promise<Surface> {
    const { client } = await signedIn("nonveg");
    return {
      async place(dish, quantity) {
        await expectOk(client, "add_to_cart", { dish_id: dish.id, quantity });
        const { confirmation_id } = await expectOk<Preview>(client, "preview_order");
        return expectOk<PlaceResult>(client, "place_order", { confirmation_id });
      },
      async cancel(orderId) {
        const res = await client.callTool({ name: "cancel_order", arguments: { order_id: orderId } });
        const text = (res.content as { text: string }[])[0]!.text;
        if (res.isError) {
          const error = JSON.parse(text).error as { code: string; refund_inr?: number; details?: { refund_inr?: number } };
          return { ok: false, code: error.code, details: error.details ?? { refund_inr: error.refund_inr } };
        }
        return { ok: true, data: res.structuredContent as CancelResult };
      },
      track: (orderId) => expectOk<OrderView>(client, "track_order", { order_id: orderId }),
    };
  }

  async function restSurface(): Promise<Surface> {
    const req = await restUser();
    const items = await import("@/app/api/cart/items/route");
    const preview = await import("@/app/api/checkout/preview/route");
    const ordersRoute = await import("@/app/api/orders/route");
    const order = await import("@/app/api/orders/[id]/route");
    const cancel = await import("@/app/api/orders/[id]/cancel/route");
    return {
      async place(dish, quantity) {
        expect((await items.POST(req("/api/cart/items", "POST", { dish_id: dish.id, quantity }), params({}))).status).toBe(200);
        const p = (await (await preview.POST(req("/api/checkout/preview", "POST"), params({}))).json()) as Preview;
        const res = await ordersRoute.POST(req("/api/orders", "POST", { confirmation_id: p.confirmation_id }), params({}));
        expect(res.status).toBe(201);
        return (await res.json()) as PlaceResult;
      },
      async cancel(orderId) {
        const res = await cancel.POST(req(`/api/orders/${orderId}/cancel`, "POST", {}), params({ id: orderId }));
        const body = (await res.json()) as CancelResult & { error?: { code: string; details?: { refund_inr?: number }; refund_inr?: number } };
        if (res.status >= 400) return { ok: false, code: body.error!.code, details: body.error!.details ?? { refund_inr: body.error!.refund_inr } };
        return { ok: true, data: body };
      },
      async track(orderId) {
        return (await (await order.GET(req(`/api/orders/${orderId}`), params({ id: orderId }))).json()) as OrderView;
      },
    };
  }

  it("cancel in each state gives the refund in the table, on REST and MCP", async () => {
    const dish = dishIn(() => true);
    const minute = getConfig().simSecondsPerMinute * 1000;
    for (const make of [mcpSurface, restSurface]) {
      const s = await make();
      // Quantity 3 makes an odd total for most prices, so the half-share rounding is exercised.
      const place = () => s.place(dish, 3);
      const refundAt = async (simMinutes: number) => {
        vi.useRealTimers();
        const placed = await place();
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date(placed.placed_at).getTime() + simMinutes * minute);
        return { placed, out: await s.cancel(placed.order_id) };
      };
      const half = (n: number) => Math.floor((n + 1) / 2);

      for (const [at, share] of [[0, 1], [1, 1], [2, 0.5]] as const) {
        const { placed, out } = await refundAt(at);
        expect(out.ok).toBe(true);
        if (out.ok) {
          expect(out.data.status).toBe("CANCELLED");
          expect(out.data.refund_inr).toBe(share === 1 ? placed.total_inr : half(placed.total_inr));
          expect(out.data.refund_percent).toBe(share * 100);
        }
      }
      // OUT_OF_DELIVERY and DELIVERED cannot be cancelled.
      for (const at of [dish.prepMinutes + 1, 10_000]) {
        const { out } = await refundAt(at);
        expect(out.ok).toBe(false);
        if (!out.ok) expect(out.code).toBe("CANNOT_CANCEL");
      }
      // A second cancel returns the earlier refund, and the status stays CANCELLED after the old schedule passed.
      const { placed, out } = await refundAt(2);
      expect(out.ok).toBe(true);
      const again = await s.cancel(placed.order_id);
      expect(again.ok).toBe(false);
      if (!again.ok && out.ok) {
        expect(again.code).toBe("ALREADY_CANCELLED");
        expect(again.details?.refund_inr).toBe(out.data.refund_inr);
      }
      vi.setSystemTime(new Date(placed.placed_at).getTime() + 10_000 * minute);
      expect((await s.track(placed.order_id)).status).toBe("CANCELLED");
      // Another user's order, or none at all.
      const stranger = await make();
      const missing = await stranger.cancel(placed.order_id);
      expect(missing.ok).toBe(false);
      if (!missing.ok) expect(missing.code).toBe("ORDER_NOT_FOUND");
      vi.useRealTimers();
    }
  });

  it("a padded order id that matches nothing is reported without the padding", async () => {
    const req = await restUser();
    const cancel = await import("@/app/api/orders/[id]/cancel/route");
    const res = await cancel.POST(req("/api/orders/x/cancel", "POST", {}), params({ id: "  ord-nothing  " }));
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { message: string } };
    expect(body.error.message).toContain("No order ord-nothing exists");
  });

  it("a blank order id to cancel is refused as input, not reported as no orders", async () => {
    const req = await restUser();
    const cancel = await import("@/app/api/orders/[id]/cancel/route");
    const res = await cancel.POST(req("/api/orders/x/cancel", "POST", {}), params({ id: "   " }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("INVALID_INPUT");
  });

  it("a cancel body that is not JSON is refused, while no body and an empty object still cancel", async () => {
    const req = await restUser();
    const items = await import("@/app/api/cart/items/route");
    const preview = await import("@/app/api/checkout/preview/route");
    const ordersRoute = await import("@/app/api/orders/route");
    const cancel = await import("@/app/api/orders/[id]/cancel/route");
    const dish = dishIn(() => true);
    const place = async () => {
      await items.POST(req("/api/cart/items", "POST", { dish_id: dish.id, quantity: 1 }), params({}));
      const p = (await (await preview.POST(req("/api/checkout/preview", "POST"), params({}))).json()) as Preview;
      return ((await (await ordersRoute.POST(req("/api/orders", "POST", { confirmation_id: p.confirmation_id }), params({}))).json()) as PlaceResult).order_id;
    };
    const withBody = (id: string, body: string) => {
      const r = req(`/api/orders/${id}/cancel`, "POST");
      return new Request(r.url, { method: "POST", headers: r.headers, body });
    };

    const id = await place();
    const bad = await cancel.POST(withBody(id, "{not json"), params({ id }));
    expect(bad.status).toBe(400);
    // The refused cancel left the order alone, so a clean one still works.
    expect((await cancel.POST(req(`/api/orders/${id}/cancel`, "POST"), params({ id }))).status).toBe(200);

    const second = await place();
    expect((await cancel.POST(withBody(second, '{"reason":"changed my mind"}'), params({ id: second }))).status).toBe(200);

    const third = await place();
    expect((await cancel.POST(withBody(third, ""), params({ id: third }))).status).toBe(200);
  });
});
