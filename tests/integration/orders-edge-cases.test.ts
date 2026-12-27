import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { buildCatalogue } from "@/core/catalogue";
import { CITIES } from "@/core/constants";
import { getDb } from "@/server/db/client";
import { orders } from "@/server/db/schema";
import { getCatalogue } from "@/server/services/catalogue";
import { verifyApiToken } from "@/server/services/tokens";

import { connect, expectError, expectOk, mintToken, setupDb } from "./helpers";

const [city] = CITIES;

beforeAll(async () => {
  await setupDb();
});
afterEach(() => {
  globalThis.__twiggyCatalogue = undefined;
});

async function userWithOrder() {
  const token = await mintToken({ diet: "nonveg", city });
  const { userId } = (await verifyApiToken(token))!;
  const client = await connect(token);
  const cat = await getCatalogue();
  const dish = [...cat.dishes.values()].find((d) => cat.restaurants.get(d.restaurantId)!.city === city && cat.restaurants.get(d.restaurantId)!.isOpen && d.priceInr < 300)!;
  await expectOk(client, "add_to_cart", { dish_id: dish.id });
  const preview = await expectOk<{ confirmation_id: string }>(client, "preview_order");
  const placed = await expectOk<{ order_id: string }>(client, "place_order", { confirmation_id: preview.confirmation_id });
  return { userId, client, dish, orderId: placed.order_id };
}

describe("a cancelled order whose refund was never recorded", () => {
  it("reports a refund of zero when tracked and when cancelled again", async () => {
    const { userId, client, orderId } = await userWithOrder();
    await expectOk(client, "cancel_order", { order_id: orderId });
    const db = await getDb();
    await db.update(orders).set({ refundInr: null }).where(eq(orders.userId, userId));
    const tracked = await expectOk<{ cancelled_at?: string; refund_inr?: number }>(client, "track_order", { order_id: orderId });
    const [stored] = await db.select({ cancelledAt: orders.cancelledAt }).from(orders).where(eq(orders.userId, userId));
    expect(stored!.cancelledAt).toBeInstanceOf(Date);
    expect(tracked.cancelled_at).toBe(stored!.cancelledAt!.toISOString());
    expect(tracked.refund_inr).toBe(0);
    const again = await expectError(client, "cancel_order", { order_id: orderId });
    expect(again.code).toBe("ALREADY_CANCELLED");
    expect(again.refund_inr).toBe(0);
  });
});

describe("usual dishes", () => {
  it("leave out a dish that is no longer in the catalogue", async () => {
    const { client, dish } = await userWithOrder();
    const before = await expectOk<{ usuals: Array<{ dish_id: string }> }>(client, "get_profile");
    expect(before.usuals.map((u) => u.dish_id)).toContain(dish.id);
    const cat = await getCatalogue();
    globalThis.__twiggyCatalogue = Promise.resolve(buildCatalogue([...cat.restaurants.values()], [...cat.dishes.values()].filter((d) => d.id !== dish.id)));
    const after = await expectOk<{ usuals: Array<{ dish_id: string }> }>(client, "get_profile");
    expect(after.usuals.map((u) => u.dish_id)).not.toContain(dish.id);
  });
});
