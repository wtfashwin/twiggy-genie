import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { Dish } from "@/core/catalogue";
import type { PlaceResult, Preview } from "@/core/schemas";
import { getDb } from "@/server/db/client";
import { orders } from "@/server/db/schema";
import { getCatalogue } from "@/server/services/catalogue";
import { placeOrder } from "@/server/services/checkout";
import { verifyApiToken } from "@/server/services/tokens";
import { eq } from "drizzle-orm";

import { call, connect, expectError, expectOk, mintToken, setupDb } from "./helpers";

// Lets a test fail the next cart lock, to show what ran before it.
const lockHook = vi.hoisted(() => ({ failNext: false }));
vi.mock("@/server/services/cart", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/server/services/cart")>();
  return {
    ...orig,
    lockCart: (...args: Parameters<typeof orig.lockCart>) => {
      if (lockHook.failNext) {
        lockHook.failNext = false;
        throw new Error("cart locked first");
      }
      return orig.lockCart(...args);
    },
  };
});

afterEach(() => vi.unstubAllGlobals());

let dish: Dish;

beforeAll(async () => {
  await setupDb();
  const cat = await getCatalogue();
  dish = [...cat.dishes.values()]
    .filter((d) => {
      const r = cat.restaurants.get(d.restaurantId)!;
      return r.city === "Bengaluru" && r.isOpen && d.priceInr < 300;
    })
    .sort((a, b) => a.id.localeCompare(b.id))[0]!;
});

async function signedIn() {
  const token = await mintToken({ diet: "nonveg", city: "Bengaluru", allergens: [] });
  return { client: await connect(token), userId: (await verifyApiToken(token))!.userId };
}

const preview = async (client: Client) => expectOk<Preview>(client, "preview_order");

describe("confirmation concurrency", () => {
  it("five parallel place_order calls with one confirmation create exactly one order", async () => {
    const { client, userId } = await signedIn();
    await expectOk(client, "add_to_cart", { dish_id: dish.id });
    const { confirmation_id } = await preview(client);
    const results = await Promise.all(Array.from({ length: 5 }, () => call<PlaceResult>(client, "place_order", { confirmation_id })));
    const won = results.filter((r) => r.ok);
    expect(won).toHaveLength(1);
    for (const r of results) if (!r.ok) expect(["CONFIRMATION_USED", "CART_CHANGED"]).toContain(r.error.code);
    expect(await (await getDb()).select().from(orders).where(eq(orders.userId, userId))).toHaveLength(1);
  });

  it("a new preview voids the older confirmation with a hint", async () => {
    const { client } = await signedIn();
    await expectOk(client, "add_to_cart", { dish_id: dish.id });
    const older = await preview(client);
    const latest = await preview(client);
    const err = await expectError(client, "place_order", { confirmation_id: older.confirmation_id });
    expect(err.code).toBe("CONFIRMATION_EXPIRED");
    expect(err.message).toMatch(/newer preview/);
    expect(err.hint).toMatch(/latest preview_order/);
    const placed = await expectOk<PlaceResult>(client, "place_order", { confirmation_id: latest.confirmation_id });
    expect(placed.status).toBe("PLACED");
  });

  it("a failed preview leaves the earlier confirmation valid", async () => {
    const { client } = await signedIn();
    await expectOk(client, "add_to_cart", { dish_id: dish.id });
    const first = await preview(client);
    await expectOk(client, "clear_cart", {});
    expect((await expectError(client, "preview_order")).code).toBe("CART_EMPTY");
    await expectOk(client, "add_to_cart", { dish_id: dish.id });
    const err = await expectError(client, "place_order", { confirmation_id: first.confirmation_id });
    expect(err.code).toBe("CART_CHANGED");
  });

  it("place_order takes the cart lock before the confirmation lock, as preview_order does", async () => {
    const { userId } = await signedIn();
    lockHook.failNext = true;
    await expect(placeOrder(userId, { confirmationId: "cnf_missing" })).rejects.toThrow("cart locked first");
  });

  it("rejects a whitespace-only confirmation_id as invalid input", async () => {
    const { client } = await signedIn();
    const res = await client.callTool({ name: "place_order", arguments: { confirmation_id: "   " } });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toMatch(/Input validation error/);
  });
});

describe("suggest_dishes", () => {
  it("returns only dishes that are safe for the user, read-only", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    const token = await mintToken({ diet: "veg", city: "Bengaluru", allergens: ["peanut"] });
    const client = await connect(token);
    const tool = (await client.listTools()).tools.find((t) => t.name === "suggest_dishes")!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
    const out = await expectOk<{ meal: string; dishes: { veg_type: string; allergens: string[] }[] }>(client, "suggest_dishes");
    expect(["breakfast", "lunch", "snack", "dinner"]).toContain(out.meal);
    expect(out.dishes.length).toBeGreaterThan(0);
    expect(out.dishes.length).toBeLessThanOrEqual(3);
    for (const d of out.dishes) expect([d.veg_type, d.allergens.includes("peanut")]).toEqual(["veg", false]);
  });
});
