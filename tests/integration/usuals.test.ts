import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import type { Catalogue, Dish } from "@/core/catalogue";
import type { PlaceResult, Preview, ProfileView } from "@/core/schemas";
import { getDb } from "@/server/db/client";
import { orders, profiles } from "@/server/db/schema";
import { getCatalogue } from "@/server/services/catalogue";
import { verifyApiToken } from "@/server/services/tokens";

import { connect, expectOk, mintToken, setupDb } from "./helpers";

let cat: Catalogue;
beforeAll(async () => {
  await setupDb();
  cat = await getCatalogue();
});

describe("usuals", () => {
  it("count units ordered, name the catalogue restaurant, and apply the budget to can_order", async () => {
    const token = await mintToken({ diet: "nonveg", city: "Bengaluru", allergens: [], budget: 2000 });
    const client = await connect(token);
    const [a, b] = [...cat.dishes.values()]
      .filter((d) => cat.restaurants.get(d.restaurantId)!.city === "Bengaluru" && cat.restaurants.get(d.restaurantId)!.isOpen && d.priceInr < 400)
      .reduce<Dish[]>((acc, d) => (acc.length === 0 || (acc.length === 1 && d.restaurantId === acc[0]!.restaurantId && d.id !== acc[0]!.id) ? [...acc, d] : acc), []);
    const order = async (dish: Dish, quantity: number) => {
      await expectOk(client, "add_to_cart", { dish_id: dish.id, quantity });
      const { confirmation_id } = await expectOk<Preview>(client, "preview_order");
      return (await expectOk<PlaceResult>(client, "place_order", { confirmation_id })).order_id;
    };
    // b is ordered on two lines of one unit each, a on one line of three: units, not lines, rank them.
    await order(b!, 1);
    await order(b!, 1);
    const big = await order(a!, 3);
    const view = () => expectOk<ProfileView>(client, "get_profile");
    expect((await view()).usuals.map((u) => [u.dish_id, u.times_ordered])).toEqual([
      [a!.id, 3],
      [b!.id, 2],
    ]);

    // The stored order name can differ from the catalogue; the usual shows the catalogue's.
    const db = await getDb();
    await db.update(orders).set({ restaurantName: "Old Name" }).where(eq(orders.id, big));
    expect((await view()).usuals[0]!.restaurant_name).toBe(cat.restaurants.get(a!.restaurantId)!.name);

    expect((await view()).usuals.every((u) => u.can_order)).toBe(true);
    const { userId } = (await verifyApiToken(token))!;
    await db.update(profiles).set({ budgetInr: a!.priceInr - 1 }).where(eq(profiles.userId, userId));
    const over = (await view()).usuals;
    expect(over.find((u) => u.dish_id === a!.id)!.can_order).toBe(false);
  });
});
