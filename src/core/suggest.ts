import type { Catalogue } from "./catalogue";
import { deliversTo, haversineKm } from "./eta";
import { checkDishSafety } from "./guardrails";
import type { Rules } from "./rules";
import type { DishCard } from "./schemas";
import { dishCard, type SearchUser } from "./search";
import { dishWords } from "./tags";

export type Meal = "breakfast" | "lunch" | "snack" | "dinner";
export type SuggestedDish = DishCard & { restaurant_id: string; restaurant_name: string };
/** Caps from the user's budget and their limits for this cart. */
export interface SuggestionLimits {
  maxPriceInr?: number;
  maxEtaMinutes?: number;
}
export interface Suggestions {
  meal: Meal;
  dishes: SuggestedDish[];
}

/** The meal for a local hour: 5 to 10 breakfast, 11 to 15 lunch, 16 to 18 snack, otherwise dinner. */
export function mealAt(hour: number): Meal {
  if (hour >= 5 && hour < 11) return "breakfast";
  if (hour >= 11 && hour < 16) return "lunch";
  if (hour >= 16 && hour < 19) return "snack";
  return "dinner";
}

/**
 * Dishes for the time of day: the best rated safe dish, at most one per restaurant and one per base dish,
 * from open restaurants that deliver to the user and within their limits. Breakfast and snack dishes carry
 * those tags; lunch and dinner are the mains (not breakfast, snack or dessert). One pass over the city.
 */
export function suggestDishes(cat: Catalogue, user: SearchUser, hour: number, rules: Rules, limits: SuggestionLimits = {}, limit = 3): Suggestions {
  const meal = mealAt(hour);
  const picks: (SuggestedDish & { base: string })[] = [];
  for (const r of cat.restaurantsByCity.get(user.city) ?? []) {
    if (!r.isOpen || !deliversTo(user, r, rules.deliveryRadiusKm)) continue;
    const km = haversineKm(user.location, r);
    for (const d of cat.dishesByRestaurant.get(r.id) ?? []) {
      const tags = dishWords(d.baseName, r.cuisine);
      const fits = meal === "breakfast" || meal === "snack" ? tags.has(meal) : !tags.has("breakfast") && !tags.has("snack") && !tags.has("dessert");
      if (!fits || d.priceInr > (limits.maxPriceInr ?? Infinity) || !checkDishSafety(user, d).safe) continue;
      const card = dishCard(d, km, rules);
      if (card.eta_minutes > (limits.maxEtaMinutes ?? Infinity)) continue;
      picks.push({ ...card, restaurant_id: r.id, restaurant_name: r.name, base: d.baseName });
    }
  }
  picks.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes);
  const used = new Set<string>();
  const dishes: SuggestedDish[] = [];
  for (const { base, ...dish } of picks) {
    if (dishes.length === limit) break;
    if (used.has(dish.restaurant_id) || used.has(base)) continue;
    used.add(dish.restaurant_id).add(base);
    dishes.push(dish);
  }
  return { meal, dishes };
}
