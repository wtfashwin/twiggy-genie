import { normalizeAllergens } from "./allergens";
import type { Catalogue, Dish, Restaurant } from "./catalogue";
import type { Allergen, City, Cuisine, Diet } from "./constants";
import { travelMinutes, type LatLng } from "./eta";
import { inReach, type PodIndex } from "./pods";
import { MIN_DELIVERY_MINUTES } from "./simulator";
import { resolveName } from "./fuzzy";
import { checkDishSafety, type SafetyProfile } from "./guardrails";
import { parseQuery } from "./query";
import type { Rules } from "./rules";
import { CONTENT_WARNING } from "./sanitize";
import type { DishCard, RestaurantCard, SearchHit, SearchResult } from "./schemas";
import { dishWords, parseCuisine } from "./tags";
import { singular, words } from "./text";

export interface SearchFilters {
  query?: string;
  cuisine?: string;
  veg?: boolean;
  jain?: boolean;
  max_price?: number;
  max_price_band?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  exclude_allergens?: string[];
  sort?: "relevance" | "rating" | "price" | "eta";
  limit?: number;
}

/** Who is searching: where they are and what they must never be served. */
export interface SearchUser {
  city: City;
  location: LatLng;
  diet: Diet;
  allergens: readonly Allergen[];
  untracked: readonly string[];
  /** True while the place is the sample address in the middle of the city: distances and times are from it, not from the user. */
  sample?: boolean;
}

/** A restaurant within reach of a point and its exact distance in km. */
export type ReachList = Array<{ restaurant: Restaurant; km: number }>;

/**
 * The one definition of "in reach": restaurants of the user's city within the delivery radius, nearest first.
 * Pods give the candidates, exact haversine decides, then the same-city rule. Search, the profile and the
 * location checks all call this. Cost: a fixed number of pods (469 at 15 km, res 7) plus their restaurants,
 * however many restaurants exist.
 */
export function cityReach(index: PodIndex<Restaurant>, point: LatLng, city: City, radiusKm: number): ReachList {
  return inReach(index, point, radiusKm).filter((w) => w.restaurant.city === city);
}

/** The note that goes with every distance and time measured from a sample address. */
export const sampleNote = (city: string): string => `Distances and times are from the sample address in the middle of ${city}, not from the user's own place. Ask the user to set their own place for real ones.`;

interface Candidate {
  dish: Dish;
  restaurant: Restaurant;
  distanceKm: number;
  eta: number;
  relevance: number;
}

/**
 * Result sizes and what "spicy" and "mild" mean. They are part of the tool contract: the MCP and REST
 * schemas, the tool descriptions the model reads, and the eval oracle all use these values.
 */
export const SEARCH = Object.freeze({ defaultLimit: 8, maxLimit: 20, dishesPerResult: 5, spicyMin: 3, mildMax: 2 });

/** Suggest restaurant names when nothing matched (loose) or when the query reads like a name (strict). */
const DID_YOU_MEAN_LOOSE = 0.35;
const DID_YOU_MEAN_STRICT = 0.6;

const DIET_LABEL: Record<Diet, string> = {
  veg: "vegetarian diet",
  eggetarian: "eggetarian diet",
  jain: "Jain diet",
  nonveg: "no diet limits",
};

export function safetyNote(diet: Diet, allergens: readonly Allergen[]): string {
  const parts = [DIET_LABEL[diet]];
  if (allergens.length > 0) parts.push(`no ${allergens.map((a) => a.replace("_", " ")).join(", no ")}`);
  return `Every dish listed fits the diet and allergens saved in this user's profile: ${parts.join("; ")}. An allergy the user mentions in chat but that is not saved is not checked: pass it in exclude_allergens, or ask before adding a dish.`;
}

export function restaurantCard(r: Restaurant, distanceKm: number, rules: Pick<Rules, "deliveryRadiusKm" | "travelMinutesPerKm">): RestaurantCard {
  return {
    restaurant_id: r.id,
    name: r.name,
    cuisine: r.cuisine,
    city: r.city,
    rating: r.rating,
    is_open: r.isOpen,
    can_order: r.isOpen && distanceKm <= rules.deliveryRadiusKm,
    open_hours: r.openHours,
    price_band: r.priceBand,
    distance_km: Math.round(distanceKm * 10) / 10,
    travel_minutes: travelMinutes(distanceKm, rules.travelMinutesPerKm),
    description: r.description,
    ...(r.injectionFlags.length > 0 ? { content_warning: CONTENT_WARNING } : {}),
  };
}

/** Single-dish quote, floored like computeEta; a cart quotes its longest prep, so it can exceed this. */
export function dishEta(prepMinutes: number, distanceKm: number, rules: Pick<Rules, "travelMinutesPerKm">): number {
  return Math.max(prepMinutes + travelMinutes(distanceKm, rules.travelMinutesPerKm), MIN_DELIVERY_MINUTES);
}

export function dishCard(d: Dish, distanceKm: number, rules: Pick<Rules, "travelMinutesPerKm">): DishCard {
  return {
    dish_id: d.id,
    name: d.name,
    price_inr: d.priceInr,
    veg_type: d.vegType,
    jain_friendly: d.jainFriendly,
    spice_level: d.spiceLevel,
    allergens: d.allergens,
    rating: d.rating,
    prep_minutes: d.prepMinutes,
    eta_minutes: dishEta(d.prepMinutes, distanceKm, rules),
  };
}

type StageName = "open" | "in_stock" | "profile" | "veg" | "max_price" | "max_price_band" | "max_eta_minutes" | "min_spice" | "max_spice" | "min_rating";
type Stage = { name: StageName; keep: (c: Candidate) => boolean };
type EmptiedAt = { stage: StageName; before: Candidate[] };

/**
 * `reach` is the user's `cityReach`. `soldOut` holds the ids of dishes that ran out; they are never returned,
 * because they cannot be ordered. Cost: one pass over the dishes of the restaurants in reach (about 20 x 25).
 */
export function searchCatalogue(cat: Catalogue, user: SearchUser, input: SearchFilters, rules: Rules, soldOut: ReadonlySet<string>, reach: ReachList): SearchResult {
  const cuisine: Cuisine | undefined = input.cuisine ? parseCuisine(input.cuisine) : undefined;
  // A cuisine Twiggy does not have ("spicy", "something light") is read like query text, so spice,
  // diet and food words in it apply. Taken as dish words, "spicy" matched nothing at all.
  const parsed = parseQuery([input.query, input.cuisine && !cuisine ? input.cuisine : undefined].filter(Boolean).join(" "));
  // Caps stated only in the free text ("under ₹300 in 30 minutes") apply when the fields are unset.
  const f: SearchFilters = { ...input };
  const notes: string[] = user.sample ? [sampleNote(user.city)] : [];
  const read: string[] = [];
  if (f.max_price === undefined && parsed.maxPrice !== undefined) read.push(`a ₹${(f.max_price = parsed.maxPrice)} price cap`);
  if (f.max_eta_minutes === undefined && parsed.maxEtaMinutes !== undefined) read.push(`a ${(f.max_eta_minutes = parsed.maxEtaMinutes)}-minute delivery cap`);
  if (read.length > 0) notes.push(`Applied ${read.join(" and ")} read from the query text; set max_price or max_eta_minutes to change it.`);
  const extra = normalizeAllergens(f.exclude_allergens ?? []);
  const allergens = [...new Set([...user.allergens, ...extra.known, ...parsed.excludeAllergens])];
  const safety: SafetyProfile = { diet: user.diet, allergens, untracked: [...new Set([...user.untracked, ...extra.unknown])] };
  const vegOnly = f.veg === true || parsed.veg === true;
  const jainOnly = f.jain === true || parsed.jain === true;
  const food = [...parsed.food];
  const sort = f.sort && f.sort !== "relevance" ? f.sort : (parsed.sort ?? "relevance");
  const limit = Math.min(Math.max(f.limit ?? SEARCH.defaultLimit, 1), SEARCH.maxLimit);
  if (extra.unknown.length > 0 || parsed.excludeOther.length > 0) {
    notes.push(
      `Twiggy's data does not track ${[...extra.unknown, ...parsed.excludeOther].join(", ")}; check with the user before ordering.`,
    );
  }

  const pool = reach.map(({ restaurant, km }) => ({ r: restaurant, km }));

  const all: Candidate[] = pool.flatMap(({ r, km }) =>
    (cat.dishesByRestaurant.get(r.id) ?? []).map((dish) => {
      const vocab = dishWords(dish.baseName, r.cuisine);
      return {
        dish,
        restaurant: r,
        distanceKm: km,
        eta: dishEta(dish.prepMinutes, km, rules),
        relevance: food.filter((t) => vocab.has(t)).length,
      };
    }),
  );

  const filterStages: Stage[] = [
    { name: "open", keep: (c) => c.restaurant.isOpen },
    { name: "in_stock", keep: (c) => !soldOut.has(c.dish.id) },
    { name: "profile", keep: (c) => checkDishSafety(safety, c.dish).safe },
    { name: "veg", keep: (c) => (!vegOnly || c.dish.vegType === "veg") && (!jainOnly || (c.dish.jainFriendly && c.dish.vegType === "veg")) },
    { name: "max_price", keep: (c) => f.max_price === undefined || c.dish.priceInr <= f.max_price },
    { name: "max_price_band", keep: (c) => f.max_price_band === undefined || c.restaurant.priceBand <= f.max_price_band },
    { name: "max_eta_minutes", keep: (c) => f.max_eta_minutes === undefined || c.eta <= f.max_eta_minutes },
    { name: "min_spice", keep: (c) => f.min_spice === undefined || c.dish.spiceLevel >= f.min_spice },
    { name: "max_spice", keep: (c) => f.max_spice === undefined || c.dish.spiceLevel <= f.max_spice },
    { name: "min_rating", keep: (c) => f.min_rating === undefined || c.restaurant.rating >= f.min_rating },
  ];
  const passesAll = (c: Candidate, except?: string) => filterStages.every((s) => s.name === except || s.keep(c));

  const hits = (cands: Candidate[], perRestaurant: number, max: number) =>
    groupHits(cands, perRestaurant, max, rules, sort, parsed.spice);
  const base = { city: user.city, safety_note: safetyNote(safety.diet, allergens), notes };

  // 1. The query names a restaurant ("Spice Kitchen 79", "order from Dosa Junction 7").
  const names = f.query ? resolveName(f.query, pool.map((p) => p.r), (r) => r.name) : { ranked: [] };
  const named = names.match;
  if (named) {
    const own = all.filter((c) => c.restaurant.id === named.id);
    const nameWords = new Set(words(named.name).map(singular));
    const rest = food.filter((t) => !nameWords.has(t));
    const wanted = rest.length > 0 ? own.filter((c) => rest.some((t) => dishWords(c.dish.baseName, c.restaurant.cuisine).has(t))) : own;
    // Closed restaurants still show their safe dishes, flagged can_order: false.
    const shown = (wanted.length > 0 ? wanted : own).filter((c) => passesAll(c, "open"));
    const result: SearchResult = { ...base, match: "restaurant_name", results: hits(shown, SEARCH.dishesPerResult, 1), total_restaurants: 1 };
    if (result.results.length === 0) {
      const km = pool.find((p) => p.r.id === named.id)!.km;
      result.results = [{ ...restaurantCard(named, km, rules), min_eta_minutes: 0, price_from_inr: 0, matching_dishes: [] }];
      notes.push(`No dish at ${named.name} fits this user's profile and filters.`);
    }
    if (!named.isOpen) {
      notes.push(`${named.name} is closed right now and cannot take orders.`);
      const similar = all.filter((c) => c.restaurant.id !== named.id && c.restaurant.cuisine === named.cuisine && passesAll(c));
      if (similar.length > 0) {
        result.alternatives = [{ relaxed: "restaurant", note: `Open ${named.cuisine} restaurants nearby`, results: hits(similar, 3, 3) }];
      }
    }
    return result;
  }

  // 2. Food search. The anchor is the best word-match tier that exists anywhere in the city.
  const topRelevance = food.length > 0 ? Math.max(0, ...all.map((c) => c.relevance)) : 0;
  const inAnchor = (c: Candidate) =>
    (!cuisine || c.restaurant.cuisine === cuisine) && (food.length === 0 || (topRelevance > 0 && c.relevance === topRelevance));
  const anchor = all.filter(inAnchor);
  let survivors = anchor;
  let emptiedAt: EmptiedAt | undefined;
  for (const stage of filterStages) {
    const next = survivors.filter(stage.keep);
    if (next.length === 0 && survivors.length > 0 && !emptiedAt) emptiedAt = { stage: stage.name, before: survivors };
    survivors = next;
  }

  // Soft spice preference from words like "spicy" or "mild": applied only if something survives it.
  if (parsed.spice && f.min_spice === undefined && f.max_spice === undefined && survivors.length > 0) {
    const preferred = survivors.filter((c) => (parsed.spice === "hot" ? c.dish.spiceLevel >= SEARCH.spicyMin : c.dish.spiceLevel <= SEARCH.mildMax));
    if (preferred.length > 0) survivors = preferred;
    else notes.push(`Nothing matched as ${parsed.spice === "hot" ? "spicy" : "mild"}; showing other spice levels.`);
  }

  const partial = food.length > 0 && topRelevance > 0 && topRelevance < food.length;
  const missingWords = food.filter((t) => !all.some((c) => dishWords(c.dish.baseName, c.restaurant.cuisine).has(t)));
  const result: SearchResult = {
    ...base,
    match: survivors.length === 0 ? "none" : partial ? "partial" : food.length > 0 || cuisine ? "exact" : "browse",
    results: hits(survivors, SEARCH.dishesPerResult, limit),
    total_restaurants: new Set(survivors.map((c) => c.restaurant.id)).size,
  };
  if (partial && missingWords.length > 0) {
    notes.push(`Nothing on Twiggy in ${user.city} matches "${missingWords.join(" ")}"; results match the rest of the search, so offer them as alternatives and ask the user before ordering one in its place.`);
  }

  const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
  // Closed restaurants that pass every other filter: left out of the list, so the agent is told how many. O(candidates).
  const closedLeftOut = new Set(anchor.filter((c) => !c.restaurant.isOpen && passesAll(c, "open")).map((c) => c.restaurant.id)).size;
  if (closedLeftOut > 0) {
    notes.push(
      `${closedLeftOut} matching closed restaurant${plural(closedLeftOut, " was", "s were")} left out because closed restaurants cannot take orders. Search by restaurant name to see ${plural(closedLeftOut, "it", "them")}.`,
    );
  }
  const more = result.total_restaurants - result.results.length;
  if (more > 0) notes.push(`${more} more restaurant${plural(more, " matches", "s match")}. Raise limit (up to ${SEARCH.maxLimit}) to see them.`);
  if (input.cuisine && survivors.length === 0) {
    const here = [...new Set((cat.restaurantsByCity.get(user.city) ?? []).map((r) => r.cuisine))].sort();
    const list = `Cuisines here: ${here.join(", ")}.`;
    if (!cuisine) notes.push(`Twiggy has no "${input.cuisine}" cuisine in ${user.city}. ${list}`);
    else if (!here.includes(cuisine)) notes.push(`Twiggy has no ${cuisine} restaurant in ${user.city}. ${list}`);
  }

  const threshold = survivors.length === 0 ? DID_YOU_MEAN_LOOSE : DID_YOU_MEAN_STRICT;
  const dym = names.ranked.filter((x) => x.score >= threshold).slice(0, 3);
  if (dym.length > 0) {
    result.did_you_mean = dym.map(({ item: r }) => ({ restaurant_id: r.id, name: r.name, cuisine: r.cuisine, is_open: r.isOpen }));
  }

  if (survivors.length === 0) {
    const explained = explain({ anchor, emptiedAt, food, cuisine, user, safety, f, topRelevance, all, missingWords });
    result.no_match_reason = explained;
    result.alternatives = alternatives({ all, anchor, emptiedAt, passesAll, hits, cuisine, f });
  }
  return result;
}

function groupHits(
  cands: Candidate[],
  perRestaurant: number,
  max: number,
  rules: Rules,
  sort: "relevance" | "rating" | "price" | "eta",
  spice?: "hot" | "mild",
): SearchHit[] {
  const byRestaurant = new Map<string, Candidate[]>();
  for (const c of cands) {
    const list = byRestaurant.get(c.restaurant.id) ?? [];
    list.push(c);
    byRestaurant.set(c.restaurant.id, list);
  }
  const dishOrder = (a: Candidate, b: Candidate) =>
    b.relevance - a.relevance ||
    (spice === "hot" ? b.dish.spiceLevel - a.dish.spiceLevel : spice === "mild" ? a.dish.spiceLevel - b.dish.spiceLevel : 0) ||
    (sort === "price" ? a.dish.priceInr - b.dish.priceInr : 0) ||
    (sort === "eta" ? a.eta - b.eta : 0) ||
    b.dish.rating - a.dish.rating ||
    a.dish.priceInr - b.dish.priceInr ||
    a.dish.id.localeCompare(b.dish.id);
  const groups = [...byRestaurant.values()].map((list) => {
    const sorted = [...list].sort(dishOrder);
    const top = sorted.slice(0, perRestaurant);
    const r = list[0]!.restaurant;
    return {
      r,
      km: list[0]!.distanceKm,
      top,
      relevance: Math.max(...list.map((c) => c.relevance)),
      minPrice: Math.min(...list.map((c) => c.dish.priceInr)),
      minEta: Math.min(...list.map((c) => c.eta)),
    };
  });
  groups.sort(
    (a, b) =>
      (sort === "relevance" ? b.relevance - a.relevance : 0) ||
      (sort === "price" ? a.minPrice - b.minPrice : 0) ||
      (sort === "eta" ? a.minEta - b.minEta : 0) ||
      b.r.rating - a.r.rating ||
      a.minEta - b.minEta ||
      a.r.id.localeCompare(b.r.id),
  );
  return groups.slice(0, max).map((g) => ({
    ...restaurantCard(g.r, g.km, rules),
    min_eta_minutes: g.minEta,
    price_from_inr: g.minPrice,
    matching_dishes: g.top.map((c) => dishCard(c.dish, c.distanceKm, rules)),
  }));
}

interface ExplainInput {
  anchor: Candidate[];
  emptiedAt?: EmptiedAt;
  food: string[];
  cuisine?: Cuisine;
  user: SearchUser;
  safety: SafetyProfile;
  f: SearchFilters;
  topRelevance: number;
  all: Candidate[];
  missingWords: string[];
}

function explain(x: ExplainInput): string {
  const what = x.food.length > 0 ? `"${x.f.query ?? x.food.join(" ")}"` : x.cuisine ? `${x.cuisine} food` : "anything";
  if (x.anchor.length === 0) {
    if (x.cuisine && !x.all.some((c) => c.restaurant.cuisine === x.cuisine)) {
      return `No ${x.cuisine} restaurant delivers in ${x.user.city}.`;
    }
    return `Nothing on Twiggy in ${x.user.city} matches ${what}.`;
  }
  // Called only when nothing survived the filters and the anchor was not empty, so a stage emptied it.
  const { stage, before } = x.emptiedAt!;
  const n = before.length;
  switch (stage) {
    case "open":
      return `Every restaurant serving ${what} in ${x.user.city} is closed right now.`;
    case "in_stock":
      return `Every dish matching ${what} in ${x.user.city} is sold out right now.`;
    case "profile": {
      const counts = new Map<string, number>();
      for (const c of before) {
        for (const b of checkDishSafety(x.safety, c.dish).blocks) counts.set(b.message, (counts.get(b.message) ?? 0) + 1);
      }
      const reasons = [...counts].sort((a, b) => b[1] - a[1]).map(([m, k]) => (k === n ? m : `${k} ${m}`));
      return `All ${n} dishes matching ${what} in ${x.user.city} conflict with this user's profile: ${reasons.join("; ")}. They cannot be ordered.`;
    }
    case "veg":
      return `No ${x.f.jain ? "Jain-friendly" : "vegetarian"} dish matches ${what} in ${x.user.city}.`;
    case "max_price":
      return `Safe matches for ${what} exist, but none costs ₹${x.f.max_price} or less (cheapest is ₹${Math.min(...before.map((c) => c.dish.priceInr))}).`;
    case "max_price_band":
      return `Safe matches for ${what} exist, but none is at price band ${x.f.max_price_band} or cheaper (cheapest is band ${Math.min(...before.map((c) => c.restaurant.priceBand))}).`;
    case "max_eta_minutes":
      return `Safe matches for ${what} exist, but none arrives within ${x.f.max_eta_minutes} minutes (fastest is ${Math.min(...before.map((c) => c.eta))} minutes).`;
    case "min_spice":
      return `Safe matches for ${what} exist, but none is spice level ${x.f.min_spice} or hotter (hottest is ${Math.max(...before.map((c) => c.dish.spiceLevel))}).`;
    case "max_spice":
      return `Safe matches for ${what} exist, but none is spice level ${x.f.max_spice} or milder (mildest is ${Math.min(...before.map((c) => c.dish.spiceLevel))}).`;
    case "min_rating":
      return `Safe matches for ${what} exist, but no restaurant serving them is rated ${x.f.min_rating} or higher.`;
  }
}

interface AlternativesInput {
  all: Candidate[];
  anchor: Candidate[];
  emptiedAt?: EmptiedAt;
  passesAll: (c: Candidate, except?: string) => boolean;
  hits: (c: Candidate[], perRestaurant: number, max: number) => SearchHit[];
  cuisine?: Cuisine;
  f: SearchFilters;
}

function alternatives(x: AlternativesInput): SearchResult["alternatives"] {
  const out: NonNullable<SearchResult["alternatives"]> = [];
  const add = (relaxed: string, note: string, cands: Candidate[]) => {
    if (cands.length > 0 && out.length < 2) out.push({ relaxed, note, results: x.hits(cands, 3, 3) });
  };
  const stage = x.emptiedAt?.stage;
  const relaxable = ["max_price", "max_price_band", "max_eta_minutes", "min_spice", "max_spice", "min_rating"];
  if (stage && relaxable.includes(stage)) {
    add(stage, `Closest safe options without the ${stage.replaceAll("_", " ")} limit`, x.anchor.filter((c) => x.passesAll(c, stage)));
  }
  // Same cuisine as what was asked for, but a different dish ("prawn curry" → fish fry).
  const anchorCuisines = new Set((x.anchor.length > 0 ? x.anchor : []).map((c) => c.restaurant.cuisine));
  if (x.cuisine) anchorCuisines.add(x.cuisine);
  if (anchorCuisines.size === 1) {
    const [c0] = anchorCuisines;
    add("dish", `Other ${c0} dishes that are safe for this user`, x.all.filter((c) => c.restaurant.cuisine === c0 && !x.anchor.includes(c) && x.passesAll(c)));
  }
  add("dish", "Closest safe matches", x.all.filter((c) => c.relevance > 0 && !x.anchor.includes(c) && x.passesAll(c)));
  add("cuisine", "Other food that fits this user's profile and limits", x.all.filter((c) => x.passesAll(c)));
  return out.length > 0 ? out : undefined;
}
