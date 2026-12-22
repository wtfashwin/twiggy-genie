import type { Catalogue } from "./catalogue";
import { deliversTo } from "./eta";
import type { Rules } from "./rules";
import type { SearchUser } from "./search";
import { orderableCard, type SuggestionLimits } from "./suggest";

/** One thing the user can type toward. Dishes carry what the suggestion line shows. */
export type IndexEntry =
  | { kind: "dish"; id: string; label: string; restaurant: string; price: number; rating: number; eta: number }
  | { kind: "restaurant"; id: string; label: string; rating: number }
  | { kind: "cuisine"; id: string; label: string };

export interface SearchIndex {
  entries: IndexEntry[];
}

/**
 * What this user can order now in their city, for typeahead: dishes that pass `orderableCard` (the same gate as
 * suggestions, so diet, allergens, stock and limits apply), the open restaurants that deliver to them and have such
 * a dish, and those restaurants' cuisines. Dishes come best rated first, then cheapest.
 */
export function buildSearchIndex(cat: Catalogue, user: SearchUser, rules: Rules, limits: SuggestionLimits = {}): SearchIndex {
  const dishes: Extract<IndexEntry, { kind: "dish" }>[] = [];
  const restaurants: IndexEntry[] = [];
  const cuisines = new Map<string, IndexEntry>();
  for (const r of cat.restaurantsByCity.get(user.city) ?? []) {
    if (!r.isOpen || !deliversTo(user, r, rules.deliveryRadiusKm)) continue;
    let any = false;
    for (const d of cat.dishesByRestaurant.get(r.id) ?? []) {
      const card = orderableCard(user, r, d, rules, limits);
      if (!card) continue;
      any = true;
      dishes.push({ kind: "dish", id: card.dish_id, label: card.name, restaurant: r.name, price: card.price_inr, rating: card.rating, eta: card.eta_minutes });
    }
    if (!any) continue; // a restaurant with nothing this user may order would only lead to an empty menu
    restaurants.push({ kind: "restaurant", id: r.id, label: r.name, rating: r.rating });
    cuisines.set(r.cuisine, { kind: "cuisine", id: r.cuisine, label: r.cuisine });
  }
  dishes.sort((a, b) => b.rating - a.rating || a.price - b.price);
  return { entries: [...cuisines.values(), ...restaurants, ...dishes] };
}
