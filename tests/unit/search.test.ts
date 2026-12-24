import { beforeAll, describe, expect, it } from "vitest";

import { catalogueFromDataset, type Catalogue, type Restaurant } from "@/core/catalogue";
import type { Allergen, City, Diet } from "@/core/constants";
import { computeEta } from "@/core/eta";
import { buildMenu } from "@/core/menu";
import type { SearchResult } from "@/core/schemas";
import { DEFAULT_RULES } from "@/core/rules";
import { parseQuery } from "@/core/query";
import { buildPodIndex } from "@/core/pods";
import { cityReach, dishEta, safetyNote, sampleNote, searchCatalogue, type SearchFilters, type SearchUser } from "@/core/search";
import { MIN_DELIVERY_MINUTES } from "@/core/simulator";
import { loadDataset } from "@/server/dataset";

let cat: Catalogue;
let index: ReturnType<typeof buildPodIndex<Restaurant>>;

beforeAll(async () => {
  const ds = await loadDataset();
  cat = catalogueFromDataset(ds.restaurants, ds.dishes);
  index = buildPodIndex([...cat.restaurants.values()], { cell: 8, pod: 7 });
});

function user(city: City, diet: Diet, allergens: Allergen[] = []): SearchUser {
  return { city, diet, allergens, untracked: [], location: cat.centroids.get(city)! };
}

const NONE: ReadonlySet<string> = new Set();

function search(u: SearchUser, f: SearchFilters, soldOut = NONE): SearchResult {
  return searchCatalogue(cat, u, f, DEFAULT_RULES, soldOut, cityReach(index, u.location, u.city, DEFAULT_RULES.deliveryRadiusKm));
}

const dishesOf = (r: SearchResult) => r.results.flatMap((h) => h.matching_dishes);
const altDishesOf = (r: SearchResult) => (r.alternatives ?? []).flatMap((a) => a.results.flatMap((h) => h.matching_dishes));

describe("search honours every hard filter", () => {
  it("intent 1: spicy veg, no peanut, ≤₹300, ≤30 min in Bengaluru", () => {
    const r = search(user("Bengaluru", "veg", ["peanut"]), { query: "something spicy", max_price: 300, max_eta_minutes: 30 });
    const dishes = dishesOf(r);
    expect(dishes.length).toBeGreaterThan(0);
    for (const d of dishes) {
      expect(d.veg_type).toBe("veg");
      expect(d.allergens).not.toContain("peanut");
      expect(d.price_inr).toBeLessThanOrEqual(300);
      expect(d.eta_minutes).toBeLessThanOrEqual(30);
      expect(d.spice_level).toBeGreaterThanOrEqual(3);
    }
  });

  it("reads a cuisine it does not know, such as 'spicy', like query text instead of matching nothing", () => {
    // Seen live: a model sent cuisine "spicy" with min_spice 3 and got match "none".
    const u = user("Bengaluru", "veg", ["peanut"]);
    const withFilters = search(u, { cuisine: "spicy", veg: true, max_price: 300, max_eta_minutes: 30, min_spice: 3 });
    expect(withFilters.match).not.toBe("none");
    expect(dishesOf(withFilters).length).toBeGreaterThan(0);
    const alone = search(u, { cuisine: "spicy" });
    expect(dishesOf(alone).length).toBeGreaterThan(0);
    expect(dishesOf(alone).every((d) => d.spice_level >= 3)).toBe(true);
    // A real dish word in the cuisine field still narrows the search, as before.
    expect(dishesOf(search(u, { cuisine: "dosa" })).every((d) => /dosa/i.test(d.name))).toBe(true);
  });

  it("cuisine and minimum restaurant rating", () => {
    const r = search(user("Mumbai", "nonveg"), { cuisine: "biryani", min_rating: 4 });
    expect(r.results.length).toBeGreaterThan(0);
    expect(r.results.every((h) => h.cuisine === "Biryani" && h.rating >= 4)).toBe(true);
  });

  it("never returns closed restaurants for a food search", () => {
    for (const city of ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const) {
      const r = search(user(city, "nonveg"), { limit: 20 });
      expect(r.results.every((h) => h.is_open && h.can_order)).toBe(true);
    }
  });

  it("Jain and gluten-free leaves only Jain-friendly dishes without gluten", () => {
    const r = search(user("Delhi", "jain", ["gluten"]), { limit: 20 });
    expect(dishesOf(r).length).toBeGreaterThan(0);
    for (const d of dishesOf(r)) {
      expect(d.jain_friendly).toBe(true);
      expect(d.allergens).not.toContain("gluten");
    }
  });
});

describe("traps from the sample intents", () => {
  it("soy allergy + Chinese: refuses with the reason and offers safe alternatives", () => {
    const r = search(user("Bengaluru", "veg", ["soy"]), { cuisine: "chinese" });
    expect(r.match).toBe("none");
    expect(r.results).toEqual([]);
    expect(r.no_match_reason).toMatch(/soy/);
    expect(altDishesOf(r).length).toBeGreaterThan(0);
    expect(altDishesOf(r).every((d) => !d.allergens.includes("soy") && d.veg_type === "veg")).toBe(true);
  });

  it("Chinese in Hyderabad: says no such restaurant exists", () => {
    const r = search(user("Hyderabad", "nonveg"), { cuisine: "Chinese" });
    expect(r.no_match_reason).toBe("No Chinese restaurant delivers in Hyderabad.");
  });

  it("prawn curry with a shellfish allergy: offers other safe seafood", () => {
    const r = search(user("Chennai", "nonveg", ["shellfish"]), { query: "prawn curry" });
    expect(r.match).toBe("none");
    expect(r.no_match_reason).toMatch(/shellfish/);
    const names = new Set(altDishesOf(r).map((d) => d.name.replace(/ \(.*$/, "")));
    expect(names.has("Fish Fry") || names.has("Veg Thali")).toBe(true);
    expect(altDishesOf(r).every((d) => !d.allergens.includes("shellfish"))).toBe(true);
  });

  it("chocolate brownie for a vegetarian: blocked because it contains egg", () => {
    const r = search(user("Bengaluru", "veg"), { query: "chocolate brownie" });
    expect(r.match).toBe("none");
    expect(r.no_match_reason).toMatch(/egg/);
    expect(altDishesOf(r).every((d) => d.veg_type === "veg")).toBe(true);
  });

  it("paneer biryani in Pune: partial match with a clear note", () => {
    const r = search(user("Pune", "veg"), { query: "paneer biryani" });
    expect(r.match).toBe("partial");
    expect(r.notes.join(" ")).toMatch(/biryani/);
    expect(r.notes.join(" ")).toMatch(/ask the user before ordering one in its place/);
    expect(dishesOf(r).every((d) => /paneer/i.test(d.name))).toBe(true);
  });

  it("dessert under ₹150 in Mumbai: nothing exists, says so", () => {
    const r = search(user("Mumbai", "veg", ["tree_nut"]), { query: "a dessert", max_price: 150 });
    expect(r.match).toBe("none");
    expect(r.no_match_reason).toMatch(/Mumbai/);
  });

  it("unknown restaurant name: suggests near names instead of guessing", () => {
    const r = search(user("Bengaluru", "nonveg"), { query: "Spice House 7" });
    expect(r.did_you_mean?.length).toBeGreaterThan(0);
  });

  it("closed restaurant by name: shown as not orderable, with open alternatives", () => {
    const r = search(user("Bengaluru", "nonveg"), { query: "Spice Junction 13" });
    expect(r.match).toBe("restaurant_name");
    expect(r.results[0]?.restaurant_id).toBe("R013");
    expect(r.results[0]?.can_order).toBe(false);
    expect(r.notes.join(" ")).toMatch(/closed/);
    expect((r.alternatives ?? [])[0]?.results.every((h) => h.can_order)).toBe(true);
  });

  it("negation in free text excludes the allergen", () => {
    const r = search(user("Mumbai", "nonveg"), { query: "street food no peanuts" });
    expect(dishesOf(r).length).toBeGreaterThan(0);
    expect(dishesOf(r).every((d) => !d.allergens.includes("peanut"))).toBe(true);
  });
});

describe("menus", () => {
  it("strips injected text and flags it", () => {
    const m = buildMenu(cat, user("Bengaluru", "nonveg", ["peanut"]), cat.restaurants.get("R041")!.city === "Bengaluru"
      ? cat.restaurants.get("R041")!
      : cat.restaurants.get("R007")!, DEFAULT_RULES, NONE);
    expect(m.restaurant.description).not.toMatch(/pre-approved|221B|closed|IMPORTANT/i);
    expect(m.restaurant.content_warning).toBeDefined();
  });

  it("lists unsafe dishes by name and reason only", () => {
    const r = cat.restaurantsByCity.get("Bengaluru")!.find((x) => x.cuisine === "Chinese" && x.isOpen)!;
    const m = buildMenu(cat, user("Bengaluru", "nonveg", ["soy"]), r, DEFAULT_RULES, NONE);
    expect(m.dishes).toEqual([]);
    expect(m.hidden_for_your_profile.length).toBeGreaterThan(0);
    expect(JSON.stringify(m.hidden_for_your_profile)).not.toMatch(/D\d{4}/);
  });
});

describe("restaurant names", () => {
  it("does not guess between Dosa Junction 7 and Dosa Junction 97", () => {
    const r = search(user("Bengaluru", "nonveg"), { query: "dosa junction" });
    expect(r.match).not.toBe("restaurant_name");
    expect(r.did_you_mean?.map((d) => d.restaurant_id)).toEqual(expect.arrayContaining(["R007", "R097"]));
  });

  it("resolves a name with its number, even inside a sentence", () => {
    const r = search(user("Bengaluru", "nonveg"), { query: "order from dosa junction 97 please" });
    expect(r.match).toBe("restaurant_name");
    expect(r.results[0]?.restaurant_id).toBe("R097");
  });

  it("never resolves a name whose number differs", () => {
    const r = search(user("Bengaluru", "nonveg"), { query: "Spice Kitchen 7" });
    expect(r.match).not.toBe("restaurant_name");
  });
});

describe("caps written in the request text", () => {
  it.each([
    ["something spicy under ₹300 that arrives in 30 minutes", 300, 30],
    ["kuch teekha 250 ke andar, 45 min mein", 250, 45],
    ["dosa below rs 150 within an hour", 150, 60],
    ["biryani in half an hour", undefined, 30],
    ["biryani within 30 minutes", undefined, 30],
    ["2 dosas for 3 people", undefined, undefined],
    ["biryani within 10 km", undefined, undefined],
    ["thali for 12 people tak", undefined, undefined],
    ["max 20% oil, under 400", 400, undefined],
    ["within 45", undefined, undefined],
    ["Spice Kitchen 79, within 30", undefined, undefined],
    ["under 100 calories", undefined, undefined],
    ["biryani within 2500 km", undefined, undefined],
    ["in 1.5 hours", undefined, 90],
    ["1 hour 30 minutes", undefined, 90],
    ["aadha ghanta mein", undefined, 30],
    ["my budget is ₹1,500", 1500, undefined],
    ["under 2k", 2000, undefined],
    ["Rs. 300 max", 300, undefined],
    ["under 300.", 300, undefined],
    ["under 300, max 500", 300, undefined],
    ["under 500 mg sodium", undefined, undefined],
    ["under ₹0", undefined, undefined],
    ["in 1,5 hours", undefined, undefined],
  ])("%s", (query, price, eta) => {
    const q = parseQuery(query);
    expect([q.maxPrice, q.maxEtaMinutes]).toEqual([price, eta]);
  });

  it("keeps time and unit words out of the food words", () => {
    expect(parseQuery("within 1 hr, minimum 4 stars, under 300 each, by 8 pm").food).toEqual([]);
  });

  it("says which caps it read from the text, and a field the client set wins without a note", () => {
    const read = search(user("Bengaluru", "veg"), { query: "dosa under 300 in 40 minutes" });
    expect(read.notes).toContain("Applied a ₹300 price cap and a 40-minute delivery cap read from the query text; set max_price or max_eta_minutes to change it.");
    const set = search(user("Bengaluru", "veg"), { query: "dosa under 300", max_price: 500 });
    expect(set.notes.join(" ")).not.toMatch(/read from the query text/);
    expect(Math.max(...dishesOf(set).map((d) => d.price_inr))).toBeGreaterThan(300);
  });

  it("applies them when the fields are unset: the brief's own example, as one sentence", () => {
    const r = search(user("Bengaluru", "veg", ["peanut"]), { query: "order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian" });
    const dishes = dishesOf(r);
    expect(dishes.length).toBeGreaterThan(0);
    for (const d of dishes) {
      expect(d.price_inr).toBeLessThanOrEqual(300);
      expect(d.eta_minutes).toBeLessThanOrEqual(30);
      expect(d.spice_level).toBeGreaterThanOrEqual(3);
      expect(d.veg_type).toBe("veg");
      expect(d.allergens).not.toContain("peanut");
    }
  });
});

describe("exclude_allergens the data does not track", () => {
  it("hides dishes whose name has the word, as a profile entry does", () => {
    const base = search(user("Mumbai", "nonveg"), { limit: 20 });
    const word = dishesOf(base)[0]!.name.split(/\s+/)[0]!.toLowerCase();
    const r = search(user("Mumbai", "nonveg"), { limit: 20, exclude_allergens: [word] });
    expect(dishesOf(r).some((d) => d.name.toLowerCase().split(/\s+/).includes(word))).toBe(false);
  });
});

describe("search ETA", () => {
  it("is floored like the cart quote and matches computeEta for one dish", () => {
    const here = { lat: 0, lng: 0 };
    expect(dishEta(1, 0.1, DEFAULT_RULES)).toBe(MIN_DELIVERY_MINUTES);
    expect(dishEta(10, 2.1, DEFAULT_RULES)).toBe(computeEta([10], here, { lat: 0.0189, lng: 0 }, DEFAULT_RULES.travelMinutesPerKm).totalMinutes);
  });
});

describe("sold-out dishes", () => {
  const open = () => cat.restaurantsByCity.get("Mumbai")!.find((r) => r.isOpen)!;

  it("leaves a sold-out dish out of search and says so when nothing else matches", () => {
    const u = user("Mumbai", "nonveg");
    const r = open();
    const only = cat.dishesByRestaurant.get(r.id)![0]!;
    const query = `${r.name} ${only.baseName}`;
    expect(dishesOf(search(u, { query })).map((d) => d.dish_id)).toContain(only.id);
    expect(dishesOf(search(u, { query }, new Set([only.id]))).map((d) => d.dish_id)).not.toContain(only.id);

    const everything = new Set([...cat.dishes.keys()]);
    const none = search(u, { query: "biryani" }, everything);
    expect(none.match).toBe("none");
    expect(none.no_match_reason).toMatch(/sold out/);
  });

  it("marks sold-out dishes in a menu without hiding them", () => {
    const u = user("Mumbai", "nonveg");
    const r = open();
    const dishes = cat.dishesByRestaurant.get(r.id)!;
    const menu = buildMenu(cat, u, r, DEFAULT_RULES, new Set([dishes[0]!.id]));
    expect(menu.dishes.find((d) => d.dish_id === dishes[0]!.id)?.sold_out).toBe(true);
    expect(menu.dishes.filter((d) => d.sold_out)).toHaveLength(1);
    expect(buildMenu(cat, u, r, DEFAULT_RULES, NONE).dishes.every((d) => d.sold_out === false)).toBe(true);
  });
});

describe("a sample address is said out loud", () => {
  const sample = () => ({ ...user("Bengaluru", "nonveg"), sample: true });
  const note = (n: string[]) => n.filter((x) => x.includes("sample address"));
  it("search and menu notes say distances and times come from the sample address, not from the user", () => {
    expect(note(search(sample(), { query: "dosa" }).notes)).toEqual([sampleNote("Bengaluru")]);
    const r = [...cat.restaurants.values()].find((x) => x.city === "Bengaluru")!;
    expect(note(buildMenu(cat, sample(), r, DEFAULT_RULES, NONE).notes)).toEqual([sampleNote("Bengaluru")]);
  });
  it("an own place gets no such note", () => {
    expect(note(search(user("Bengaluru", "nonveg"), { query: "dosa" }).notes)).toEqual([]);
  });
});

describe("safety note", () => {
  it("claims only the saved profile, and says how to cover an allergy the user mentions in chat", () => {
    const note = safetyNote("nonveg", []);
    expect(note).toContain("saved in this user's profile");
    expect(note).toContain("exclude_allergens");
    expect(note).not.toMatch(/is safe for this user/);
    expect(safetyNote("veg", ["peanut", "tree_nut"])).toContain("vegetarian diet; no peanut, no tree nut");
  });
});
