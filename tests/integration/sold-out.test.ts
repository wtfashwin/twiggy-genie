import type { Client } from "@modelcontextprotocol/client";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { Dish } from "@/core/catalogue";
import type { CartView, MenuResult, PlaceResult, Preview, SearchResult } from "@/core/schemas";
import { resetConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { confirmations, orders, soldOutDishes } from "@/server/db/schema";
import { swapCartDish } from "@/server/services/cart";
import { getCatalogue } from "@/server/services/catalogue";
import { setDishStock } from "@/server/services/stock";
import { verifyApiToken } from "@/server/services/tokens";

import { connect, expectError, expectOk, mintToken, setupDb } from "./helpers";

let restaurantId: string;
let dishes: Dish[];

beforeAll(async () => {
  await setupDb();
  const cat = await getCatalogue();
  const r = (cat.restaurantsByCity.get("Bengaluru") ?? []).find((x) => x.isOpen && x.cuisine === "North Indian")!;
  restaurantId = r.id;
  // Veg and cheap, so every test user can order them whatever the profile.
  dishes = (cat.dishesByRestaurant.get(r.id) ?? []).filter((d) => d.vegType === "veg" && d.allergens.length === 0).sort((a, b) => a.id.localeCompare(b.id));
});

afterEach(async () => {
  await (await getDb()).delete(soldOutDishes);
  delete process.env.ADMIN_KEY;
  resetConfig();
});

async function signedIn() {
  const token = await mintToken({ diet: "veg", city: "Bengaluru", allergens: [] });
  return { client: await connect(token), userId: (await verifyApiToken(token))!.userId };
}

const soldOut = (dish: Dish) => setDishStock({ dishId: dish.id, soldOut: true });
const menuOf = (client: Client) => expectOk<MenuResult>(client, "get_menu", { restaurant_id: restaurantId });
const ids = (r: SearchResult) => r.results.flatMap((h) => h.matching_dishes.map((d) => d.dish_id));

describe("sold-out dishes", () => {
  it("changes nothing while no dish is sold out", async () => {
    const { client } = await signedIn();
    expect((await menuOf(client)).dishes.every((d) => d.sold_out === false)).toBe(true);
    await expectOk(client, "add_to_cart", { dish_id: dishes[0]!.id });
  });

  it("get_menu lists a sold-out dish, marked and not orderable, while search leaves it out", async () => {
    const { client } = await signedIn();
    const target = dishes[0]!;
    const query = `${target.baseName}`;
    expect(ids(await expectOk<SearchResult>(client, "search_restaurants", { query, limit: 20 }))).toContain(target.id);
    await soldOut(target);
    expect(ids(await expectOk<SearchResult>(client, "search_restaurants", { query, limit: 20 }))).not.toContain(target.id);
    const entry = (await menuOf(client)).dishes.find((d) => d.dish_id === target.id);
    expect(entry?.sold_out).toBe(true);
    const err = await expectError(client, "add_to_cart", { dish_id: target.id });
    expect(err.code).toBe("OUT_OF_STOCK");
    expect(err.hint).toMatch(/another dish/);
  });

  it("suggest_dishes never returns a sold-out dish", async () => {
    const { client } = await signedIn();
    const first = await expectOk<{ dishes: { dish_id: string }[] }>(client, "suggest_dishes");
    for (const d of first.dishes) await setDishStock({ dishId: d.dish_id, soldOut: true });
    const after = await expectOk<{ dishes: { dish_id: string }[] }>(client, "suggest_dishes");
    expect(after.dishes.filter((d) => first.dishes.some((f) => f.dish_id === d.dish_id))).toEqual([]);
  });

  it("update_cart_item refuses a higher quantity of a dish that sold out, but still lowers or removes it", async () => {
    const { client } = await signedIn();
    const target = dishes[0]!;
    await expectOk(client, "add_to_cart", { dish_id: target.id, quantity: 2 });
    await soldOut(target);
    expect((await expectError(client, "update_cart_item", { dish_id: target.id, quantity: 3 })).code).toBe("OUT_OF_STOCK");
    expect((await expectOk<CartView>(client, "update_cart_item", { dish_id: target.id, quantity: 1 })).items[0]!.qty).toBe(1);
    expect((await expectOk<CartView>(client, "update_cart_item", { dish_id: target.id, quantity: 0 })).items).toEqual([]);
  });

  it("refuses Genie's one-tap swap to a sold-out dish and leaves the cart as it was", async () => {
    const { client, userId } = await signedIn();
    const [kept, target] = [dishes[0]!, dishes[1]!];
    await expectOk(client, "add_to_cart", { dish_id: kept.id, quantity: 2 });
    await soldOut(target);
    await expect(swapCartDish(userId, target.id)).rejects.toMatchObject({ code: "OUT_OF_STOCK" });
    const view = await expectOk<CartView>(client, "view_cart");
    expect(view.items.map((i) => [i.dish_id, i.qty])).toEqual([[kept.id, 2]]);
  });

  it("view_cart reports a sold-out item as a problem and preview_order refuses the cart", async () => {
    const { client } = await signedIn();
    const target = dishes[0]!;
    await expectOk(client, "add_to_cart", { dish_id: target.id });
    await soldOut(target);
    const view = await expectOk<CartView>(client, "view_cart");
    expect(view.notes.join(" ")).toMatch(/sold out/);
    const err = await expectError(client, "preview_order");
    expect(err.code).toBe("OUT_OF_STOCK");
  });

  it("refuses place_order for a dish that sold out after the preview, creates no order, and voids the confirmation", async () => {
    const { client, userId } = await signedIn();
    const target = dishes[0]!;
    await expectOk(client, "add_to_cart", { dish_id: target.id });
    const { confirmation_id } = await expectOk<Preview>(client, "preview_order");
    await soldOut(target);

    const refused = await expectError(client, "place_order", { confirmation_id });
    expect(refused.code).toBe("OUT_OF_STOCK");
    const db = await getDb();
    expect(await db.select().from(orders).where(eq(orders.userId, userId))).toHaveLength(0);

    // Back in stock, the old confirmation still cannot be used: the user must see a new preview.
    await setDishStock({ dishId: target.id, soldOut: false });
    const reuse = await expectError(client, "place_order", { confirmation_id });
    expect(reuse.code).toBe("CONFIRMATION_EXPIRED");
    expect(await db.select().from(orders).where(eq(orders.userId, userId))).toHaveLength(0);
    const [row] = await db.select().from(confirmations).where(eq(confirmations.id, confirmation_id));
    expect(row?.orderId).toBeNull();

    const fresh = await expectOk<Preview>(client, "preview_order");
    const placed = await expectOk<PlaceResult>(client, "place_order", { confirmation_id: fresh.confirmation_id });
    expect(placed.status).toBe("PLACED");
  });

  it("reads stock once per menu and once per search, however many dishes are involved", async () => {
    const { client } = await signedIn();
    const db = (await getDb()) as unknown as { $client: { query: (...a: unknown[]) => Promise<unknown> } };
    const query = vi.spyOn(db.$client, "query");
    // PGlite receives the SQL as a string; node-postgres (CI, production) receives a { text, values } object.
    const sqlOf = (q: unknown) => (typeof q === "string" ? q : ((q as { text?: string } | null)?.text ?? ""));
    const stockReads = () => query.mock.calls.filter(([q]) => sqlOf(q).includes("sold_out_dishes")).length;

    const menu = await menuOf(client);
    expect(menu.dishes.length).toBeGreaterThan(10);
    expect(stockReads()).toBe(1);
    query.mockClear();
    await expectOk(client, "search_restaurants", { limit: 20 });
    expect(stockReads()).toBe(1);
    query.mockRestore();
  });
});

describe("POST /api/admin/stock", () => {
  const post = async (key: string | undefined, body: unknown) => {
    const { POST } = await import("@/app/api/admin/stock/route");
    return POST(
      new Request("http://twiggy.test/api/admin/stock", {
        method: "POST",
        headers: { "content-type": "application/json", ...(key ? { "x-admin-key": key } : {}) },
        body: JSON.stringify(body),
      }),
    );
  };
  const KEY = "admin-key-of-16-chars";

  it("is 404 while ADMIN_KEY is not set", async () => {
    expect((await post(KEY, { dish_id: dishes[0]!.id, sold_out: true })).status).toBe(404);
  });

  it("is 403 for a missing or wrong key and changes nothing", async () => {
    process.env.ADMIN_KEY = KEY;
    resetConfig();
    expect((await post(undefined, { dish_id: dishes[0]!.id, sold_out: true })).status).toBe(403);
    expect((await post("wrong-key-of-16-chars", { dish_id: dishes[0]!.id, sold_out: true })).status).toBe(403);
    expect(await (await getDb()).select().from(soldOutDishes)).toEqual([]);
  });

  it("marks a dish sold out and back in stock with the right key", async () => {
    process.env.ADMIN_KEY = KEY;
    resetConfig();
    const out = await post(KEY, { dish_id: dishes[0]!.id, sold_out: true, note: "no paneer" });
    expect(out.status).toBe(200);
    expect(await out.json()).toMatchObject({ dish_id: dishes[0]!.id, sold_out: true, note: "no paneer" });
    expect(await (await getDb()).select().from(soldOutDishes)).toHaveLength(1);
    const back = await post(KEY, { dish_id: dishes[0]!.id, sold_out: false });
    expect(await back.json()).toEqual({ dish_id: dishes[0]!.id, sold_out: false });
    expect(await (await getDb()).select().from(soldOutDishes)).toEqual([]);
    expect((await post(KEY, { dish_id: "D9999", sold_out: true })).status).toBe(404);
  });

  it("keeps the earlier note when a repeat sold-out call gives none", async () => {
    process.env.ADMIN_KEY = KEY;
    resetConfig();
    await post(KEY, { dish_id: dishes[0]!.id, sold_out: true, note: "out till 5pm" });
    const again = await post(KEY, { dish_id: dishes[0]!.id, sold_out: true });
    expect(await again.json()).toMatchObject({ sold_out: true, note: "out till 5pm" });
    const replaced = await post(KEY, { dish_id: dishes[0]!.id, sold_out: true, note: "out for the day" });
    expect(await replaced.json()).toMatchObject({ note: "out for the day" });
  });
});
