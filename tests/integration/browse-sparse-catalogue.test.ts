import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { CITIES } from "@/core/constants";
import { buildCatalogue } from "@/core/catalogue";
import { getCatalogue } from "@/server/services/catalogue";
import { menuForUser, searchForUser, searchIndexForUser, suggestForUser } from "@/server/services/browse";

import { verifyApiToken } from "@/server/services/tokens";

import { mintToken, setupDb } from "./helpers";

const [homeCity] = CITIES;

beforeAll(async () => {
  await setupDb();
});
afterEach(() => {
  globalThis.__twiggyCatalogue = undefined;
});

async function newUser(profile: { diet: string; allergens?: string[]; city: string }) {
  const token = await mintToken(profile);
  const { userId } = (await verifyApiToken(token))!;
  return { userId, token };
}

/** The real catalogue with some restaurants and dishes taken out, as the app would see it after a data change. */
async function installCatalogue(keepRestaurant: (id: string, city: string) => boolean, keepDish: (id: string, restaurantId: string) => boolean = () => true) {
  const cat = await getCatalogue();
  const restaurants = [...cat.restaurants.values()].filter((r) => keepRestaurant(r.id, r.city));
  const dishes = [...cat.dishes.values()].filter((d) => keepDish(d.id, d.restaurantId) && restaurants.some((r) => r.id === d.restaurantId));
  globalThis.__twiggyCatalogue = Promise.resolve(buildCatalogue(restaurants, dishes));
  return { restaurants, dishes, original: cat };
}

describe("the typeahead index", () => {
  it("lists dishes the user can eat, and none that break their diet or allergens", async () => {
    const { userId } = await newUser({ diet: "veg", allergens: ["peanut"], city: homeCity });
    const cat = await getCatalogue();
    const index = await searchIndexForUser(userId);
    const dishEntries = index.entries.filter((e) => e.kind === "dish");
    expect(dishEntries.length).toBeGreaterThan(0);
    for (const e of dishEntries) {
      const dish = cat.dishes.get(e.id)!;
      expect(dish.vegType).toBe("veg");
      expect(dish.allergens).not.toContain("peanut");
    }
  });

  it("is empty for a city the catalogue has no restaurants in", async () => {
    const { userId } = await newUser({ diet: "veg", city: homeCity });
    await installCatalogue((_id, city) => city !== homeCity);
    expect((await searchIndexForUser(userId)).entries).toEqual([]);
  });
});

describe("browsing a city that has no restaurants", () => {
  it("finds nothing, suggests nothing, and offers no restaurant names", async () => {
    const { userId } = await newUser({ diet: "veg", city: homeCity });
    await installCatalogue((_id, city) => city !== homeCity);
    expect((await searchForUser(userId, {})).results).toEqual([]);
    expect((await suggestForUser(userId)).dishes ?? []).toEqual([]);
    const error = await menuForUser(userId, "no such place").catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "RESTAURANT_NOT_FOUND", details: { did_you_mean: [] } });
  });
});

describe("menuForUser", () => {
  it("opens a restaurant of another city when asked for it by exact name, since the name is unambiguous", async () => {
    const { userId } = await newUser({ diet: "nonveg", city: homeCity });
    const cat = await getCatalogue();
    const elsewhere = [...cat.restaurants.values()].find((r) => r.city !== homeCity)!;
    const menu = await menuForUser(userId, elsewhere.name);
    expect(JSON.stringify(menu)).toContain(elsewhere.id);
  });

  it("suggests up to three restaurant names of the user's city when nothing matches", async () => {
    const { userId } = await newUser({ diet: "nonveg", city: homeCity });
    const error = (await menuForUser(userId, "zzzz qqqq").catch((e: unknown) => e)) as { code: string; details: { did_you_mean: Array<{ restaurant_id: string; name: string }> } };
    expect(error.code).toBe("RESTAURANT_NOT_FOUND");
    const cat = await getCatalogue();
    expect(error.details.did_you_mean.length).toBeLessThanOrEqual(3);
    for (const s of error.details.did_you_mean) expect(cat.restaurants.get(s.restaurant_id)!.city).toBe(homeCity);
  });

  it("shows a restaurant with no dishes as an empty menu", async () => {
    const { userId } = await newUser({ diet: "nonveg", city: homeCity });
    const cat = await getCatalogue();
    const bare = [...cat.restaurants.values()].find((r) => r.city === homeCity)!;
    globalThis.__twiggyCatalogue = Promise.resolve(buildCatalogue([...cat.restaurants.values()], [...cat.dishes.values()].filter((d) => d.restaurantId !== bare.id)));
    const menu = await menuForUser(userId, bare.id);
    expect(JSON.stringify(menu)).toContain(bare.id);
    const index = await searchIndexForUser(userId);
    expect(index.entries.some((e) => e.kind === "dish" && cat.dishes.get(e.id)!.restaurantId === bare.id)).toBe(false);
  });
});
