import { beforeAll, describe, expect, it } from "vitest";

import { buildCatalogue, catalogueFromDataset, type Catalogue, type Dish, type Restaurant } from "@/core/catalogue";
import { CITIES, type City } from "@/core/constants";
import { buildMenu } from "@/core/menu";
import { buildPodIndex } from "@/core/pods";
import { DEFAULT_RULES } from "@/core/rules";
import { buildSearchIndex } from "@/core/search-index";
import { cityReach, searchCatalogue, type SearchFilters, type SearchUser } from "@/core/search";
import { suggestDishes, type Weather } from "@/core/suggest";
import { dishWords } from "@/core/tags";
import { loadDataset } from "@/server/dataset";

let cat: Catalogue;

beforeAll(async () => {
  const ds = await loadDataset();
  cat = catalogueFromDataset(ds.restaurants, ds.dishes);
});

const rules = DEFAULT_RULES;
const NONE: ReadonlySet<string> = new Set();

const userIn = (c: Catalogue, city: City): SearchUser => ({ city, diet: "nonveg", allergens: [], untracked: [], location: c.centroids.get(city)! });

function run(c: Catalogue, u: SearchUser, f: SearchFilters, soldOut: ReadonlySet<string> = NONE) {
  const index = buildPodIndex([...c.restaurants.values()], { cell: 8, pod: 7 });
  return searchCatalogue(c, u, f, rules, soldOut, cityReach(index, u.location, u.city, rules.deliveryRadiusKm));
}

/** The same catalogue with some dishes or restaurants taken out or changed. */
function derive(change: { dishes?: (d: Dish) => boolean; restaurants?: (r: Restaurant) => Restaurant | undefined }): Catalogue {
  const restaurants = [...cat.restaurants.values()].flatMap((r) => (change.restaurants ? [change.restaurants(r)] : [r])).filter((r): r is Restaurant => r !== undefined);
  const dishes = [...cat.dishes.values()].filter(change.dishes ?? (() => true));
  return buildCatalogue(restaurants, dishes);
}

/** A city with open restaurants in reach, and one single-word food that several of its dishes carry. */
function plentifulFood(): { city: City; word: string; user: SearchUser; open: Array<{ dish: Dish; restaurant: Restaurant }> } {
  for (const city of CITIES) {
    const user = userIn(cat, city);
    const index = buildPodIndex([...cat.restaurants.values()], { cell: 8, pod: 7 });
    const reach = cityReach(index, user.location, city, rules.deliveryRadiusKm).map((w) => w.restaurant);
    const counts = new Map<string, number>();
    for (const r of reach.filter((x) => x.isOpen)) {
      for (const d of cat.dishesByRestaurant.get(r.id) ?? []) {
        for (const w of dishWords(d.baseName, r.cuisine)) counts.set(w, (counts.get(w) ?? 0) + 1);
      }
    }
    const word = [...counts].filter(([w]) => /^[a-z]+$/.test(w)).sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!word) continue;
    const open = reach.filter((r) => r.isOpen).flatMap((r) => (cat.dishesByRestaurant.get(r.id) ?? []).filter((d) => dishWords(d.baseName, r.cuisine).has(word)).map((dish) => ({ dish, restaurant: r })));
    return { city, word, user, open };
  }
  throw new Error("the catalogue has no city with open restaurants and dishes");
}

describe("why a search found nothing, one reason per filter that emptied it", () => {
  it("gives a different reason for every filter that rules out all the matches", () => {
    const { word, user, open } = plentifulFood();
    const dishes = open.map((x) => x.dish);
    const prices = dishes.map((d) => d.priceInr);
    const bands = open.map((x) => x.restaurant.priceBand);
    const etas = open.map((x) => Math.max(x.dish.prepMinutes, 0));
    const spices = dishes.map((d) => d.spiceLevel);
    const ratings = open.map((x) => x.restaurant.rating);
    const cases: Array<[string, SearchFilters, ReadonlySet<string>, number | undefined]> = [
      ["in_stock", {}, new Set(dishes.map((d) => d.id)), undefined],
      ["max_price", { max_price: Math.min(...prices) - 1 }, NONE, Math.min(...prices)],
      ["max_price_band", { max_price_band: Math.min(...bands) - 1 }, NONE, Math.min(...bands)],
      ["max_eta_minutes", { max_eta_minutes: Math.min(...etas) - 1 }, NONE, undefined],
      ["min_spice", { min_spice: Math.max(...spices) + 1 }, NONE, Math.max(...spices)],
      ["max_spice", { max_spice: Math.min(...spices) - 1 }, NONE, Math.min(...spices)],
      ["min_rating", { min_rating: Math.max(...ratings) + 0.1 }, NONE, undefined],
    ];
    const reasons = new Set<string>();
    for (const [stage, filters, soldOut, cited] of cases) {
      const result = run(cat, user, { query: word, ...filters }, soldOut);
      expect(result.match, stage).toBe("none");
      expect(result.results, stage).toEqual([]);
      const reason = result.no_match_reason!;
      expect(reason, stage).toContain(word);
      if (cited !== undefined) expect(reason, stage).toContain(String(cited));
      reasons.add(reason);
    }
    expect(reasons.size).toBe(cases.length);
  });

  it("says every restaurant serving the food is closed when they all are", () => {
    const { city, word, user } = plentifulFood();
    const closed = derive({ restaurants: (r) => (r.city === city ? { ...r, isOpen: false } : r) });
    const result = run(closed, userIn(closed, city), { query: word });
    expect(result.match).toBe("none");
    expect(result.no_match_reason).toContain(city);
    expect(result.no_match_reason).not.toBe(run(cat, user, { query: word, max_price: -1 }).no_match_reason);
  });

  it("names the diet filter, vegetarian or Jain, that removed every match", () => {
    for (const [city, user] of CITIES.map((c) => [c, userIn(cat, c)] as const)) {
      const index = buildPodIndex([...cat.restaurants.values()], { cell: 8, pod: 7 });
      const open = cityReach(index, user.location, city, rules.deliveryRadiusKm).map((w) => w.restaurant).filter((r) => r.isOpen);
      const byWord = new Map<string, Dish[]>();
      for (const r of open) for (const d of cat.dishesByRestaurant.get(r.id) ?? []) for (const w of dishWords(d.baseName, r.cuisine)) byWord.set(w, [...(byWord.get(w) ?? []), d]);
      const meaty = [...byWord].find(([w, ds]) => /^[a-z]+$/.test(w) && ds.every((d) => d.vegType !== "veg"));
      if (!meaty) continue;
      const veg = run(cat, user, { query: meaty[0], veg: true });
      const jain = run(cat, user, { query: meaty[0], jain: true });
      expect(veg.match).toBe("none");
      expect(jain.match).toBe("none");
      expect(veg.no_match_reason).not.toBe(jain.no_match_reason);
      return;
    }
    throw new Error("no food in any city is only non-vegetarian");
  });
});

describe("search wording", () => {
  it("orders dishes by spice in the direction the user asked for", () => {
    const { user } = plentifulFood();
    for (const [word, sign] of [["spicy", -1], ["mild", 1]] as const) {
      const dishLists = run(cat, user, { query: word, limit: 20 }).results.map((h) => h.matching_dishes.map((d) => d.spice_level));
      const ordered = dishLists.filter((l) => l.length > 1);
      expect(ordered.length).toBeGreaterThan(0);
      for (const levels of ordered) for (let i = 1; i < levels.length; i++) expect(sign * (levels[i]! - levels[i - 1]!)).toBeGreaterThanOrEqual(0);
    }
  });

  it("says so, and keeps the matches, when none has the spice level the words ask for", () => {
    const { user } = plentifulFood();
    const index = buildPodIndex([...cat.restaurants.values()], { cell: 8, pod: 7 });
    const open = cityReach(index, user.location, user.city, rules.deliveryRadiusKm).map((w) => w.restaurant).filter((r) => r.isOpen);
    const byWord = new Map<string, Dish[]>();
    for (const r of open) for (const d of cat.dishesByRestaurant.get(r.id) ?? []) for (const w of dishWords(d.baseName, r.cuisine)) byWord.set(w, [...(byWord.get(w) ?? []), d]);
    const only = (keep: (spice: number) => boolean) => [...byWord].find(([w, ds]) => /^[a-z]+$/.test(w) && ds.every((d) => keep(d.spiceLevel)))?.[0];
    const notHot = only((s) => s < 3);
    const notMild = only((s) => s > 2);
    const contradicted = [[notHot, "spicy"], [notMild, "mild"]].filter((pair): pair is [string, string] => pair[0] !== undefined);
    expect(contradicted.length).toBeGreaterThan(0);
    for (const [food, spice] of contradicted) {
      const dishes = byWord.get(food)!;
      expect(dishes.length).toBeGreaterThan(0);
      expect(dishes.every((d) => (spice === "spicy" ? d.spiceLevel < 3 : d.spiceLevel > 2))).toBe(true);
      const plain = run(cat, user, { query: food });
      const asked = run(cat, user, { query: `${spice} ${food}` });
      expect(plain.results.length).toBeGreaterThan(0);
      expect(asked.results.map((h) => h.restaurant_id)).toEqual(plain.results.map((h) => h.restaurant_id));
      expect(asked.notes.some((n) => n.includes(spice))).toBe(true);
    }
  });

  it("keeps only Jain-friendly vegetarian dishes for a Jain request", () => {
    const { user } = plentifulFood();
    const dishes = run(cat, user, { jain: true, limit: 20 }).results.flatMap((h) => h.matching_dishes);
    expect(dishes.length).toBeGreaterThan(0);
    expect(dishes.every((d) => d.jain_friendly && d.veg_type === "veg")).toBe(true);
  });
});

describe("a restaurant named in the query", () => {
  it("answers with the restaurant itself when it has no dishes, and says why", () => {
    const { city, user } = plentifulFood();
    const bare = [...cat.restaurants.values()].find((r) => r.city === city && r.isOpen && (cat.dishesByRestaurant.get(r.id)?.length ?? 0) > 0)!;
    const sparse = derive({ dishes: (d) => d.restaurantId !== bare.id });
    const result = run(sparse, userIn(sparse, city), { query: bare.name });
    expect(result.match).toBe("restaurant_name");
    expect(result.results.map((h) => h.restaurant_id)).toEqual([bare.id]);
    expect(result.results[0]!.matching_dishes).toEqual([]);
    expect(result.notes.some((n) => n.includes(bare.name))).toBe(true);
    expect(user.city).toBe(city);
  });

  it("falls back to the restaurant's whole menu when the other words in the query match none of its dishes", () => {
    const { city, user } = plentifulFood();
    const named = [...cat.restaurants.values()].find((r) => r.city === city && r.isOpen && (cat.dishesByRestaurant.get(r.id)?.length ?? 0) > 0)!;
    const withFood = run(cat, user, { query: `${named.name} zzqxv` });
    expect(withFood.match).toBe("restaurant_name");
    expect(withFood.results[0]!.restaurant_id).toBe(named.id);
    expect(withFood.results[0]!.matching_dishes.length).toBeGreaterThan(0);
  });
});

describe("a closed restaurant named in the query", () => {
  it("offers open restaurants of the same cuisine when there are some, and none when there are not", () => {
    const { city, user } = plentifulFood();
    const inCity = [...cat.restaurants.values()].filter((r) => r.city === city);
    const target = inCity.find((r) => inCity.some((o) => o.id !== r.id && o.cuisine === r.cuisine && o.isOpen) && (cat.dishesByRestaurant.get(r.id)?.length ?? 0) > 0)!;
    const closedTarget = derive({ restaurants: (r) => (r.id === target.id ? { ...r, isOpen: false } : r) });
    const withOthers = run(closedTarget, userIn(closedTarget, city), { query: target.name });
    expect(withOthers.alternatives?.[0]?.results.length).toBeGreaterThan(0);
    expect(withOthers.alternatives![0]!.results.every((h) => h.cuisine === target.cuisine && h.restaurant_id !== target.id && h.is_open)).toBe(true);

    const allClosed = derive({ restaurants: (r) => (r.city === city && r.cuisine === target.cuisine ? { ...r, isOpen: false } : r) });
    const alone = run(allClosed, userIn(allClosed, city), { query: target.name });
    expect(alone.match).toBe("restaurant_name");
    expect(alone.alternatives).toBeUndefined();
    expect(user.city).toBe(city);
  });
});

describe("a catalogue where a city or a restaurant has nothing", () => {
  it("explains a cuisine search in a city the catalogue does not hold", () => {
    const { city } = plentifulFood();
    const without = derive({ restaurants: (r) => (r.city === city ? undefined : r) });
    const index = buildPodIndex([...without.restaurants.values()], { cell: 8, pod: 7 });
    const user: SearchUser = { ...userIn(cat, city) };
    const result = searchCatalogue(without, user, { cuisine: "biryani" }, rules, NONE, cityReach(index, user.location, city, rules.deliveryRadiusKm));
    expect(result.match).toBe("none");
    expect(result.results).toEqual([]);
    expect(result.notes.some((n) => n.includes(city))).toBe(true);
  });

  it("skips restaurants without dishes in search, menus, typeahead and suggestions", () => {
    const { city, user } = plentifulFood();
    const empty = [...cat.restaurants.values()].find((r) => r.city === city && r.isOpen && (cat.dishesByRestaurant.get(r.id)?.length ?? 0) > 0)!;
    const sparse = derive({ dishes: (d) => d.restaurantId !== empty.id });
    const u = userIn(sparse, city);
    expect(run(sparse, u, { limit: 20 }).results.map((h) => h.restaurant_id)).not.toContain(empty.id);
    expect(buildMenu(sparse, u, sparse.restaurants.get(empty.id)!, rules, NONE).dishes).toEqual([]);
    const index = buildSearchIndex(sparse, u, rules);
    expect(index.entries.some((e) => e.kind === "restaurant" && e.id === empty.id)).toBe(false);
    expect(index.entries.some((e) => e.kind === "restaurant")).toBe(true);
    expect(suggestDishes(sparse, u, 13, rules).dishes.every((d) => d.restaurant_id !== empty.id)).toBe(true);
    expect(user.city).toBe(city);
  });

  it("gives no typeahead entries and no suggestions in a city with no restaurants", () => {
    const { city } = plentifulFood();
    const without = derive({ restaurants: (r) => (r.city === city ? undefined : r) });
    const u = userIn(cat, city);
    expect(buildSearchIndex(without, u, rules).entries).toEqual([]);
    expect(suggestDishes(without, u, 13, rules).dishes).toEqual([]);
  });
});

describe("suggestions in pleasant weather", () => {
  it("rank like no weather at all, because pleasant weather leans nowhere", () => {
    const { user } = plentifulFood();
    const pleasant: Weather = "pleasant";
    const plain = suggestDishes(cat, user, 13, rules);
    const withWeather = suggestDishes(cat, user, 13, rules, {}, 3, pleasant);
    expect(withWeather.dishes.map((d) => d.dish_id)).toEqual(plain.dishes.map((d) => d.dish_id));
    expect(plain.dishes.length).toBeGreaterThan(0);
  });
});
