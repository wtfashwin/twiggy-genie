import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { Dish } from "@/core/catalogue";
import type { PlaceResult, Preview } from "@/core/schemas";
import { getDb } from "@/server/db/client";
import { confirmations, orders, restaurants } from "@/server/db/schema";
import { getCatalogue } from "@/server/services/catalogue";
import { formatDuration, placeOrder } from "@/server/services/checkout";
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

  it("refuses a blank or whitespace-only confirmation_id with CONFIRMATION_REQUIRED", async () => {
    const { client } = await signedIn();
    for (const confirmation_id of ["", "   "]) {
      const err = await expectError(client, "place_order", { confirmation_id });
      expect(err.code).toBe("CONFIRMATION_REQUIRED");
      expect(err.message).toMatch(/needs the confirmation_id that preview_order returned/);
      expect(err.hint).toMatch(/preview_order, show the summary/);
    }
  });

  it("place_order advertises confirmation_id as a required string without trim, min or max", async () => {
    const { client } = await signedIn();
    const tool = (await client.listTools()).tools.find((t) => t.name === "place_order")!;
    const schema = tool.inputSchema as { required?: string[]; properties: Record<string, Record<string, unknown>> };
    expect(schema.required).toContain("confirmation_id");
    expect(schema.properties.confirmation_id).toMatchObject({ type: "string" });
    expect(schema.properties.confirmation_id).not.toHaveProperty("minLength");
    expect(schema.properties.confirmation_id).not.toHaveProperty("maxLength");
  });

  it("a missing confirmation_id stays the SDK's plain text", async () => {
    const { client } = await signedIn();
    const res = await client.callTool({ name: "place_order", arguments: {} });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toMatch(/Input validation error/);
  });

  it("trims the id, and an over-long id is CONFIRMATION_NOT_FOUND", async () => {
    const { client } = await signedIn();
    await expectOk(client, "add_to_cart", { dish_id: dish.id });
    const { confirmation_id } = await preview(client);
    const placed = await expectOk<PlaceResult>(client, "place_order", { confirmation_id: `  ${confirmation_id}  ` });
    expect(placed.status).toBe("PLACED");
    const err = await expectError(client, "place_order", { confirmation_id: "cnf_" + "x".repeat(500) });
    expect(err.code).toBe("CONFIRMATION_NOT_FOUND");
  });

  it("an id over 28 characters is refused before any database work", async () => {
    const { client } = await signedIn();
    lockHook.failNext = true; // the cart lock is the first query inside the transaction
    const err = await expectError(client, "place_order", { confirmation_id: "cnf_" + "x".repeat(25) });
    const lockWasReached = !lockHook.failNext;
    lockHook.failNext = false;
    expect(err.code).toBe("CONFIRMATION_NOT_FOUND");
    expect(lockWasReached).toBe(false);
  });

  it("the expiry message states the configured time", async () => {
    const { client } = await signedIn();
    await expectOk(client, "add_to_cart", { dish_id: dish.id });
    const { confirmation_id } = await preview(client);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 10 * 60 * 1000 + 1000);
    try {
      const err = await expectError(client, "place_order", { confirmation_id });
      expect(err.code).toBe("CONFIRMATION_EXPIRED");
      expect(err.message).toBe("This confirmation expired. Confirmations last 10 minutes.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("formats the confirmation time in minutes or seconds", () => {
    expect([600, 60, 30, 90, 120].map(formatDuration)).toEqual(["10 minutes", "1 minute", "30 seconds", "90 seconds", "2 minutes"]);
  });

  it("the replaced-or-sold-out message is true for both causes", async () => {
    const { client } = await signedIn();
    await expectOk(client, "add_to_cart", { dish_id: dish.id });
    const older = await preview(client);
    await preview(client);
    const err = await expectError(client, "place_order", { confirmation_id: older.confirmation_id });
    expect(err.code).toBe("CONFIRMATION_EXPIRED");
    expect(err.message).toMatch(/no longer valid/);
    expect(err.message).toMatch(/newer preview/);
    expect(err.message).toMatch(/sold out/);
  });

  it("a restaurant closed in the database after preview is refused even when the cached catalogue says open", async () => {
    const { client, userId } = await signedIn();
    await expectOk(client, "add_to_cart", { dish_id: dish.id });
    const { confirmation_id } = await preview(client);
    const db = await getDb();
    await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, dish.restaurantId));
    try {
      const err = await expectError(client, "place_order", { confirmation_id });
      expect(err.code).toBe("RESTAURANT_CLOSED");
    } finally {
      await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, dish.restaurantId));
    }
    const [conf] = await db.select().from(confirmations).where(eq(confirmations.id, confirmation_id));
    expect(conf!.usedAt).toBeNull();
    expect(await db.select().from(orders).where(eq(orders.userId, userId))).toHaveLength(0);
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
