import type { Catalogue, Restaurant } from "./catalogue";
import { deliversTo, haversineKm } from "./eta";
import { checkDishSafety, describeBlocks } from "./guardrails";
import type { Rules } from "./rules";
import type { MenuResult } from "./schemas";
import { dishCard, restaurantCard, safetyNote, sampleNote, type SearchUser } from "./search";

/** A restaurant's menu as this user may order it: safe dishes with ids (sold-out ones marked), unsafe ones by name and reason only. */
export function buildMenu(cat: Catalogue, user: SearchUser, restaurant: Restaurant, rules: Rules, soldOut: ReadonlySet<string>): MenuResult {
  const km = haversineKm(user.location, restaurant);
  const notes: string[] = user.sample ? [sampleNote(user.city)] : [];
  if (!restaurant.isOpen) notes.push(`${restaurant.name} is closed right now and cannot take orders.`);
  if (!deliversTo(user, restaurant, rules.deliveryRadiusKm)) {
    notes.push(`${restaurant.name} does not deliver to this user's address in ${user.city}.`);
  }
  const safety = { diet: user.diet, allergens: user.allergens, untracked: user.untracked };
  const safe = [];
  const hidden = new Map<string, { name: string; count: number; reason: string }>();
  for (const dish of cat.dishesByRestaurant.get(restaurant.id) ?? []) {
    const verdict = checkDishSafety(safety, dish);
    if (verdict.safe) {
      safe.push({ ...dishCard(dish, km, rules), sold_out: soldOut.has(dish.id) });
      continue;
    }
    const reason = describeBlocks(verdict.blocks);
    const key = `${dish.baseName}|${reason}`;
    const entry = hidden.get(key) ?? { name: dish.baseName, count: 0, reason };
    entry.count += 1;
    hidden.set(key, entry);
  }
  safe.sort((a, b) => a.name.localeCompare(b.name) || a.price_inr - b.price_inr);
  const names = safe.map((d) => d.name);
  if (new Set(names).size < names.length) {
    notes.push("Some dishes share a name but differ in price or spice. Use the dish_id of the exact one you mean.");
  }
  return {
    restaurant: restaurantCard(restaurant, km, rules),
    dishes: safe,
    hidden_for_your_profile: [...hidden.values()],
    safety_note: safetyNote(user.diet, user.allergens),
    notes,
  };
}
