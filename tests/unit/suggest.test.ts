import { beforeAll, describe, expect, it } from "vitest";

import { catalogueFromDataset, type Catalogue } from "@/core/catalogue";
import type { Allergen, City, Diet } from "@/core/constants";
import { DEFAULT_RULES } from "@/core/rules";
import type { SearchUser } from "@/core/search";
import { mealAt, suggestDishes } from "@/core/suggest";
import { dishWords } from "@/core/tags";
import { loadDataset } from "@/server/dataset";

let cat: Catalogue;
beforeAll(async () => {
  const ds = await loadDataset();
  cat = catalogueFromDataset(ds.restaurants, ds.dishes);
});

const user = (city: City, diet: Diet, allergens: Allergen[] = []): SearchUser => ({ city, location: cat.centroids.get(city)!, diet, allergens });
const facts = (id: string) => {
  const dish = cat.dishes.get(id)!;
  const r = cat.restaurants.get(dish.restaurantId)!;
  return { dish, r, tags: dishWords(dish.baseName, r.cuisine) };
};

describe("suggestions by time of day", () => {
  it.each([
    [4, "dinner"],
    [5, "breakfast"],
    [10, "breakfast"],
    [11, "lunch"],
    [15, "lunch"],
    [16, "snack"],
    [18, "snack"],
    [19, "dinner"],
    [23, "dinner"],
  ] as const)("hour %i is %s", (hour, meal) => {
    expect(mealAt(hour)).toBe(meal);
  });

  it("offers safe breakfast dishes in the morning: diet, allergens, budget, open, one per restaurant and per dish", () => {
    const s = suggestDishes(cat, user("Bengaluru", "veg", ["peanut", "dairy"]), 8, DEFAULT_RULES, { maxPriceInr: 300 });
    expect(s.meal).toBe("breakfast");
    expect(s.dishes.length).toBeGreaterThan(0);
    for (const d of s.dishes) {
      const { dish, r, tags } = facts(d.dish_id);
      expect([tags.has("breakfast"), dish.vegType, r.isOpen, r.city]).toEqual([true, "veg", true, "Bengaluru"]);
      expect(dish.allergens.filter((a) => a === "peanut" || a === "dairy")).toEqual([]);
      expect(d.price_inr).toBeLessThanOrEqual(300);
    }
    expect(new Set(s.dishes.map((d) => d.restaurant_id)).size).toBe(s.dishes.length);
    expect(new Set(s.dishes.map((d) => facts(d.dish_id).dish.baseName)).size).toBe(s.dishes.length);
    // The cheapest breakfast in Bengaluru costs ₹228, so a ₹200 budget leaves nothing to suggest.
    expect(suggestDishes(cat, user("Bengaluru", "veg"), 8, DEFAULT_RULES, { maxPriceInr: 200 }).dishes).toEqual([]);
  });

  it("offers mains at dinner and snacks in the evening", () => {
    const dinner = suggestDishes(cat, user("Mumbai", "nonveg"), 21, DEFAULT_RULES);
    expect(dinner.dishes).toHaveLength(3);
    for (const d of dinner.dishes) {
      const { r, tags } = facts(d.dish_id);
      expect(tags.has("breakfast") || tags.has("snack") || r.cuisine === "Desserts").toBe(false);
    }
    const snack = suggestDishes(cat, user("Mumbai", "nonveg"), 17, DEFAULT_RULES);
    expect(snack.dishes.every((d) => facts(d.dish_id).tags.has("snack"))).toBe(true);
  });

  it("respects a delivery-time limit for this cart", () => {
    const all = suggestDishes(cat, user("Mumbai", "nonveg"), 21, DEFAULT_RULES, {}, 50).dishes;
    const cap = Math.min(...all.map((d) => d.eta_minutes)) + 5;
    const fast = suggestDishes(cat, user("Mumbai", "nonveg"), 21, DEFAULT_RULES, { maxEtaMinutes: cap }).dishes;
    expect(fast.length).toBeGreaterThan(0);
    expect(fast.every((d) => d.eta_minutes <= cap)).toBe(true);
  });
});
