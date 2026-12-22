import type { Client } from "@modelcontextprotocol/client";
import { beforeAll, describe, expect, it } from "vitest";

import type { Dish } from "@/core/catalogue";
import type { PlaceResult, Preview } from "@/core/schemas";
import { getDb } from "@/server/db/client";
import { orders } from "@/server/db/schema";
import { getCatalogue } from "@/server/services/catalogue";
import { verifyApiToken } from "@/server/services/tokens";
import { eq } from "drizzle-orm";

import { call, connect, expectError, expectOk, mintToken, setupDb } from "./helpers";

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

  it("rejects a whitespace-only confirmation_id as invalid input", async () => {
    const { client } = await signedIn();
    const res = await client.callTool({ name: "place_order", arguments: { confirmation_id: "   " } });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toMatch(/Input validation error/);
  });
});

describe("suggest_dishes", () => {
  it("returns safe dishes for the user, read-only", async () => {
    const { client } = await signedIn();
    const tool = (await client.listTools()).tools.find((t) => t.name === "suggest_dishes")!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
    const out = await expectOk<{ meal: string; dishes: { veg_type: string }[] }>(client, "suggest_dishes");
    expect(["breakfast", "lunch", "snack", "dinner"]).toContain(out.meal);
    expect(out.dishes.length).toBeLessThanOrEqual(3);
  });
});
