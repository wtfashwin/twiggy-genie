import type { Client } from "@modelcontextprotocol/client";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type { Catalogue, Dish } from "@/core/catalogue";
import type { CartView, Preview } from "@/core/schemas";
import { getDb } from "@/server/db/client";
import { profiles, soldOutDishes } from "@/server/db/schema";
import { getCatalogue } from "@/server/services/catalogue";
import { setDishStock } from "@/server/services/stock";
import { verifyApiToken } from "@/server/services/tokens";

import { connect, expectError, expectOk, mintToken, setupDb } from "./helpers";

let cat: Catalogue;
const closedNow: { isOpen: boolean }[] = [];

beforeAll(async () => {
  await setupDb();
  cat = await getCatalogue();
});

afterEach(async () => {
  for (const r of closedNow.splice(0)) r.isOpen = true;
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
    close(dish);
    await setDishStock({ dishId: dish.id, soldOut: true });
    expect((await expectError(client, "place_order", { confirmation_id: preview.confirmation_id })).code).toBe("RESTAURANT_CLOSED");
  });

  it("add, preview and place give the same closed code, message and hint", async () => {
    const { client } = await signedIn("nonveg");
    const dish = dishIn(() => true);
    const name = cat.restaurants.get(dish.restaurantId)!.name;
    await expectOk(client, "add_to_cart", { dish_id: dish.id });
    const { confirmation_id } = await expectOk<Preview>(client, "preview_order");
    close(dish);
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
