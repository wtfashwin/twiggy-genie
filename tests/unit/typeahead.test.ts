import { beforeAll, describe, expect, it } from "vitest";

import { buildTypeahead, rank, replaceFragment, trailingFragments } from "@/components/chat/typeahead";
import { catalogueFromDataset, type Catalogue } from "@/core/catalogue";
import { DEFAULT_RULES } from "@/core/rules";
import { buildSearchIndex, type IndexEntry } from "@/core/search-index";
import type { SearchUser } from "@/core/search";
import { loadDataset } from "@/server/dataset";

describe("trailing fragments", () => {
  it("offers the last 3, 2 then 1 words", () => {
    expect(trailingFragments("I want paneer butter mas").map((f) => f.text)).toEqual(["paneer butter mas", "butter mas", "mas"]);
  });
  it("skips fragments under two characters and input ending in a space", () => {
    expect(trailingFragments("p")).toEqual([]);
    expect(trailingFragments("pan ")).toEqual([]);
    expect(trailingFragments("")).toEqual([]);
    expect(trailingFragments("a b").map((f) => f.text)).toEqual(["a b"]);
  });
  it("replaces only the fragment", () => {
    const [longest] = trailingFragments("Order one paneer butter mas");
    expect(replaceFragment("Order one paneer butter mas", longest!, "Paneer Butter Masala from X")).toBe("Order one Paneer Butter Masala from X");
    const one = trailingFragments("hello pan").at(-1)!;
    expect(replaceFragment("hello pan", one, "Pancake")).toBe("hello Pancake");
  });
});

describe("typeahead over the search index", () => {
  let cat: Catalogue;
  beforeAll(async () => {
    const ds = await loadDataset();
    cat = catalogueFromDataset(ds.restaurants, ds.dishes);
  });
  const veg: SearchUser = { city: "Bengaluru", location: undefined as never, diet: "veg", allergens: ["peanut"], untracked: [] };

  it("never lists a dish the user may not order", () => {
    const user = { ...veg, location: cat.centroids.get("Bengaluru")! };
    const { entries } = buildSearchIndex(cat, user, DEFAULT_RULES);
    const dishes = entries.filter((e): e is Extract<IndexEntry, { kind: "dish" }> => e.kind === "dish");
    expect(dishes.length).toBeGreaterThan(0);
    for (const e of dishes) {
      const d = cat.dishes.get(e.id)!;
      expect(d.vegType).not.toBe("non-veg");
      expect(d.allergens).not.toContain("peanut");
    }
    expect(buildTypeahead(entries)("biry")?.entries.length).toBeGreaterThan(0);
  });

  it("leaves out sold-out dishes and closed restaurants", () => {
    const user = { ...veg, location: cat.centroids.get("Bengaluru")! };
    const base = buildSearchIndex(cat, user, DEFAULT_RULES).entries.filter((e) => e.kind === "dish");
    const gone = base[0]!;
    const after = buildSearchIndex(cat, user, DEFAULT_RULES, { soldOut: new Set([gone.id]) }).entries;
    expect(after.some((e) => e.kind === "dish" && e.id === gone.id)).toBe(false);
    expect(after.filter((e) => e.kind === "dish")).toHaveLength(base.length - 1);

    const r = cat.restaurants.get(cat.dishes.get(gone.id)!.restaurantId)!;
    const closed = { ...cat, restaurantsByCity: new Map(cat.restaurantsByCity).set(user.city, (cat.restaurantsByCity.get(user.city) ?? []).map((x) => (x.id === r.id ? { ...x, isOpen: false } : x))) };
    const none = buildSearchIndex(closed, user, DEFAULT_RULES).entries;
    expect(none.some((e) => e.kind === "restaurant" && e.id === r.id)).toBe(false);
    expect(none.some((e) => e.kind === "dish" && e.restaurant === r.name)).toBe(false);
  });

  it("ranks by rating before price however dear the dish", () => {
    const dish = (id: string, rating: number, price: number): IndexEntry => ({ kind: "dish", id, label: "Thali", restaurant: "X", price, rating, eta: 20 });
    expect(rank(dish("a", 4.5, 1500))).toBeGreaterThan(rank(dish("b", 4.4, 100)));
    expect(rank({ kind: "cuisine", id: "c", label: "Thali" })).toBeGreaterThan(rank(dish("a", 5, 1)));
  });
});
