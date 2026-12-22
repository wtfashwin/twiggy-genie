import type { Catalogue, Dish, Restaurant } from "./catalogue";
import { deliversTo, haversineKm } from "./eta";
import { checkDishSafety } from "./guardrails";
import type { Rules } from "./rules";
import type { DishCard } from "./schemas";
import { dishCard, type SearchUser } from "./search";
import { dishWords } from "./tags";

export type Meal = "breakfast" | "lunch" | "snack" | "dinner";
export type SuggestedDish = DishCard & { restaurant_id: string; restaurant_name: string };
/** Caps from the user's budget and their limits for this cart, plus the dishes that ran out. */
export interface SuggestionLimits {
  maxPriceInr?: number;
  maxEtaMinutes?: number;
  soldOut?: ReadonlySet<string>;
}
export interface Suggestions {
  meal: Meal;
  dishes: SuggestedDish[];
  /** Why the order leans a way, e.g. "Rainy in Mumbai". Absent when only the time of day applied. */
  reason?: string;
}
export type Weather = "rain" | "hot" | "cold" | "pleasant";

/** Dish words that fit each weather, from existing tags only. Pleasant weather has no lean. */
const WEATHER_WORDS: Readonly<Record<Exclude<Weather, "pleasant">, readonly string[]>> = {
  rain: ["snack", "fried", "curry"],
  hot: ["healthy", "salad", "light"],
  cold: ["curry", "comfort", "paratha"],
};
const WEATHER_LABEL: Readonly<Record<Weather, string>> = { rain: "Rainy", hot: "Hot", cold: "Cool", pleasant: "Pleasant" };

/** Open-Meteo WMO codes 51-67 (drizzle, rain), 80-82 (showers) and 95-99 (thunderstorm) are rain. */
export function classifyWeather(temperatureC: number, precipitationMm: number, weatherCode: number): Weather {
  if (precipitationMm > 0.1 || (weatherCode >= 51 && weatherCode <= 67) || (weatherCode >= 80 && weatherCode <= 82) || weatherCode >= 95) return "rain";
  if (temperatureC >= 32) return "hot";
  if (temperatureC <= 18) return "cold";
  return "pleasant";
}

/** The hour in India, whatever clock the server or the browser runs on. */
export function istHour(now: Date): number {
  return Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Asia/Kolkata" }).format(now));
}

/** The meal for a local hour: 5 to 10 breakfast, 11 to 15 lunch, 16 to 18 snack, otherwise dinner. */
export function mealAt(hour: number): Meal {
  if (hour >= 5 && hour < 11) return "breakfast";
  if (hour >= 11 && hour < 16) return "lunch";
  if (hour >= 16 && hour < 19) return "snack";
  return "dinner";
}

/** The dish as a card if this user may order it now: restaurant open and delivering, dish safe and in stock, within limits. */
export function orderableCard(user: SearchUser, r: Restaurant, d: Dish, rules: Rules, limits: SuggestionLimits = {}): SuggestedDish | undefined {
  if (!r.isOpen || !deliversTo(user, r, rules.deliveryRadiusKm) || d.priceInr > (limits.maxPriceInr ?? Infinity) || !checkDishSafety(user, d).safe || limits.soldOut?.has(d.id)) return undefined;
  const card = dishCard(d, haversineKm(user.location, r), rules);
  return card.eta_minutes > (limits.maxEtaMinutes ?? Infinity) ? undefined : { ...card, restaurant_id: r.id, restaurant_name: r.name };
}

/**
 * Dishes for the time of day: the best rated safe dish, at most one per restaurant and one per base dish,
 * from open restaurants that deliver to the user and within their limits. Breakfast and snack dishes carry
 * those tags; lunch and dinner are the mains (not breakfast, snack or dessert). With weather, dishes that fit
 * it rank first; the safety filters run before any ranking. One pass over the city.
 */
export function suggestDishes(cat: Catalogue, user: SearchUser, hour: number, rules: Rules, limits: SuggestionLimits = {}, limit = 3, weather?: Weather): Suggestions {
  const meal = mealAt(hour);
  const leanWords = weather && weather !== "pleasant" ? WEATHER_WORDS[weather] : [];
  const picks: { dish: SuggestedDish; base: string; lean: boolean }[] = [];
  for (const r of cat.restaurantsByCity.get(user.city) ?? []) {
    if (!r.isOpen || !deliversTo(user, r, rules.deliveryRadiusKm)) continue;
    for (const d of cat.dishesByRestaurant.get(r.id) ?? []) {
      const tags = dishWords(d.baseName, r.cuisine);
      const fits = meal === "breakfast" || meal === "snack" ? tags.has(meal) : !tags.has("breakfast") && !tags.has("snack") && !tags.has("dessert");
      const card = fits ? orderableCard(user, r, d, rules, limits) : undefined;
      if (card) picks.push({ dish: card, base: d.baseName, lean: leanWords.some((w) => tags.has(w)) });
    }
  }
  picks.sort((a, b) => Number(b.lean) - Number(a.lean) || b.dish.rating - a.dish.rating || a.dish.eta_minutes - b.dish.eta_minutes);
  const used = new Set<string>();
  const dishes: SuggestedDish[] = [];
  let leaned = false;
  for (const { dish, base, lean } of picks) {
    if (dishes.length === limit) break;
    if (used.has(dish.restaurant_id) || used.has(base)) continue;
    used.add(dish.restaurant_id).add(base);
    dishes.push(dish);
    leaned ||= lean;
  }
  return { meal, dishes, ...(leaned ? { reason: `${WEATHER_LABEL[weather!]} in ${user.city}` } : {}) };
}
