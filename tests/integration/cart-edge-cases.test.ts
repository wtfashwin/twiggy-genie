import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { ALLERGENS, CITIES } from "@/core/constants";
import { getDb, type Db } from "@/server/db/client";
import { cartItems, carts } from "@/server/db/schema";
import { getCatalogue } from "@/server/services/catalogue";
import { groupLines, groupWarnings, itemsHash, constraintsView, addToCart, clearCart, setCartConstraints, updateCartItem, viewCart } from "@/server/services/cart";
import { loadUserContext } from "@/server/services/context";
import { updateProfile } from "@/server/services/auth";
import { createEvalUser, normalizeProfile } from "@/server/services/users";

import { setupDb } from "./helpers";

const [homeCity] = CITIES;

let db: Db;
beforeAll(async () => {
  await setupDb();
  db = await getDb();
});

type Profile = { diet?: string; allergens?: string[]; city?: string };
const newUser = async (profile: Profile = {}) => (await createEvalUser(normalizeProfile({ diet: "nonveg", city: homeCity, ...profile }))).userId;

/** Dishes of one open restaurant in `city`, cheapest first, that a user with no restrictions may order. */
async function menuIn(city: string) {
  const cat = await getCatalogue();
  const restaurant = [...cat.restaurants.values()].filter((r) => r.city === city && r.isOpen).sort((a, b) => a.id.localeCompare(b.id)).find((r) => (cat.dishesByRestaurant.get(r.id) ?? []).length >= 3)!;
  const dishes = [...cat.dishesByRestaurant.get(restaurant.id)!].sort((a, b) => a.priceInr - b.priceInr || a.id.localeCompare(b.id));
  return { restaurant, dishes, cat };
}

describe("cart fingerprints and views of limits", () => {
  it("fingerprints the same lines the same way in any order, and a cart with no restaurant apart from one with it", () => {
    const lines = [{ dishId: "a", qty: 1 }, { dishId: "b", qty: 2 }];
    expect(itemsHash("r1", lines)).toBe(itemsHash("r1", [...lines].reverse()));
    expect(itemsHash(null, lines)).not.toBe(itemsHash("r1", lines));
    expect(itemsHash("r1", lines)).not.toBe(itemsHash("r1", [{ dishId: "a", qty: 2 }, lines[1]!]));
  });

  it("shows excluded allergens in the limits only when there are some", () => {
    expect(constraintsView({ excludeAllergens: [ALLERGENS[0]] })).toMatchObject({ exclude_allergens: [ALLERGENS[0]] });
    expect(constraintsView({ excludeAllergens: [] })).not.toHaveProperty("exclude_allergens");
    expect(constraintsView({})).toEqual({});
  });
});

describe("limits for one order", () => {
  it("merges allergens named in separate calls and names the cart dish that now conflicts", async () => {
    const { dishes } = await menuIn(homeCity);
    const withAllergen = dishes.find((d) => d.allergens.length > 0)!;
    const userId = await newUser();
    await addToCart(userId, { dishId: withAllergen.id, quantity: 1 });
    const [first] = withAllergen.allergens;
    const other = ALLERGENS.find((a) => a !== first)!;
    const one = await setCartConstraints(userId, { excludeAllergens: [first!] });
    expect(one.cart_conflicts.map((c) => [c.dish_id, c.name])).toContainEqual([withAllergen.id, withAllergen.name]);
    const two = await setCartConstraints(userId, { excludeAllergens: [other] });
    expect(two.effective_allergens).toEqual(expect.arrayContaining([first, other]));
  });

  it("says the profile diet still applies when an order limit tries to loosen it", async () => {
    const userId = await newUser({ diet: "veg" });
    const loosened = await setCartConstraints(userId, { diet: "nonveg" });
    const stricter = await setCartConstraints(userId, { diet: "jain", reset: true });
    expect(loosened.effective_diet).toBe("veg");
    expect(loosened.note).toContain("veg");
    expect(stricter.note).not.toBe(loosened.note);
  });

  it("refuses a dish that would push the delivery time past the limit, with the times", async () => {
    const { dishes } = await menuIn(homeCity);
    const userId = await newUser();
    const limit = 1;
    await setCartConstraints(userId, { maxEtaMinutes: limit });
    const error = await addToCart(userId, { dishId: dishes[0]!.id, quantity: 1 }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "CONSTRAINT_VIOLATION", details: { max_eta_minutes: limit } });
    expect((error as { details: { eta_minutes: number } }).details.eta_minutes).toBeGreaterThan(limit);
  });

  it("notes in the cart view that the delivery time is above a limit set after the dish was added", async () => {
    const { dishes } = await menuIn(homeCity);
    const userId = await newUser();
    await addToCart(userId, { dishId: dishes[0]!.id, quantity: 1 });
    await setCartConstraints(userId, { maxEtaMinutes: 1 });
    const view = await viewCart(userId);
    expect(view.notes.some((n) => /ETA/.test(n))).toBe(true);
  });

  it("notes that the restaurant no longer delivers to a user who moved to another city", async () => {
    const { dishes } = await menuIn(homeCity);
    const userId = await newUser();
    await addToCart(userId, { dishId: dishes[0]!.id, quantity: 1 });
    const elsewhere = CITIES.find((c) => c !== homeCity)!;
    await updateProfile(userId, { city: elsewhere });
    const view = await viewCart(userId);
    expect(view.restaurant?.can_order).toBe(false);
    expect(view.notes.some((n) => /does not deliver/.test(n))).toBe(true);
  });
});

describe("adding a dish from a restaurant that does not deliver to the user", () => {
  it("is refused with the user's city named, not the host's address", async () => {
    const cat = await getCatalogue();
    const userId = await newUser();
    const faraway = [...cat.restaurants.values()].find((r) => r.city !== homeCity && r.isOpen && (cat.dishesByRestaurant.get(r.id) ?? []).length > 0)!;
    const error = await addToCart(userId, { dishId: cat.dishesByRestaurant.get(faraway.id)![0]!.id, quantity: 1 }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "OUT_OF_DELIVERY_AREA" });
    expect((error as Error).message).toContain(homeCity);
    expect((error as Error).message).not.toMatch(/host/);
  });
});

describe("changing a cart", () => {
  it("refuses to change a dish that is not in the cart and points to add_to_cart", async () => {
    const { dishes } = await menuIn(homeCity);
    const userId = await newUser();
    const error = await updateCartItem(userId, { dishId: dishes[0]!.id, quantity: 2 }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "NOT_IN_CART" });
    expect((error as { hint: string }).hint).toMatch(/add_to_cart/);
  });

  it("changes one dish's quantity and leaves the other dishes as they were", async () => {
    const { dishes } = await menuIn(homeCity);
    const [a, b] = dishes;
    const userId = await newUser();
    await addToCart(userId, { dishId: a!.id, quantity: 1 });
    await addToCart(userId, { dishId: b!.id, quantity: 2 });
    const view = await updateCartItem(userId, { dishId: a!.id, quantity: 3 });
    expect(view.items.map((i) => [i.dish_id, i.qty]).sort()).toEqual([[a!.id, 3], [b!.id, 2]].sort());
  });

  it("names a restaurant-less cart 'another restaurant' when it holds dishes but no restaurant", async () => {
    const { dishes } = await menuIn(homeCity);
    const userId = await newUser();
    await db.insert(carts).values({ userId }).onConflictDoNothing();
    await db.insert(cartItems).values({ userId, dishId: dishes[0]!.id, qty: 1 });
    const cat = await getCatalogue();
    const otherRestaurant = [...cat.restaurants.values()].find((r) => r.city === homeCity && r.isOpen && r.id !== dishes[0]!.restaurantId && (cat.dishesByRestaurant.get(r.id) ?? []).length > 0)!;
    const error = await addToCart(userId, { dishId: cat.dishesByRestaurant.get(otherRestaurant.id)![0]!.id, quantity: 1 }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "CART_RESTAURANT_CONFLICT" });
    expect((error as Error).message).toMatch(/another restaurant/);
    await db.delete(cartItems).where(eq(cartItems.userId, userId));
    await clearCart(userId);
  });
});

describe("group helpers fed a cart the group knows nothing about", () => {
  it("adds no warning for a dish nobody in the group is recorded as adding", async () => {
    const { dishes, cat } = await menuIn(homeCity);
    const userId = await newUser();
    const ctx = await loadUserContext(db, userId);
    expect(groupWarnings(cat, ctx, [{ dishId: dishes[0]!.id, qty: 1 }] as never, new Map())).toEqual([]);
  });

  it("shows nobody as having added a dish the group's view does not list", async () => {
    const { dishes } = await menuIn(homeCity);
    const line = { dish_id: dishes[0]!.id, name: dishes[0]!.name, qty: 1 } as never;
    const scope = { view: { items: [] } } as never;
    expect(groupLines([line], scope)).toEqual([{ ...(line as object), added_by: [] }]);
    expect(groupLines([line], undefined)).toEqual([line]);
  });
});
