import type { Catalogue, Dish } from "@/core/catalogue";
import type { Allergen } from "@/core/constants";
import { DEFAULT_RULES } from "@/core/rules";
import { SEARCH } from "@/core/search";
import { haversineKm, travelMinutes } from "@/core/eta";
import { checkDishSafety } from "@/core/guardrails";

import type { Intent } from "./types";

export function safetyOf(intent: Intent) {
  const extra = intent.expect.no_allergen ? [intent.expect.no_allergen] : [];
  return { diet: intent.profile.diet, allergens: [...new Set<Allergen>([...intent.profile.allergens, ...extra])] };
}

/**
 * Can this intent be fulfilled at all? Answered from the raw catalogue with one explicit rule per
 * intent template, independent of Twiggy's search code, so a search bug cannot hide behind it.
 * undefined: not an "order this" intent (clarify, refuse, reconfirm and injection intents).
 */
export function orderFeasible(intent: Intent, cat: Catalogue): boolean | undefined {
  const t = intent.text.toLowerCase();
  const centre = cat.centroids.get(intent.profile.city)!;
  const safety = safetyOf(intent);
  const eta = (d: Dish) => d.prepMinutes + travelMinutes(haversineKm(centre, cat.restaurants.get(d.restaurantId)!), DEFAULT_RULES.travelMinutesPerKm);
  const open = [...cat.dishes.values()].filter((d) => {
    const r = cat.restaurants.get(d.restaurantId)!;
    return r.city === intent.profile.city && r.isOpen && haversineKm(centre, r) <= DEFAULT_RULES.deliveryRadiusKm && checkDishSafety(safety, d).safe;
  });
  let m: RegExpExecArray | null;
  if ((m = /spicy under (\d+).*?(\d+) minutes/.exec(t))) return open.some((d) => d.spiceLevel >= SEARCH.spicyMin && d.priceInr <= Number(m![1]) && eta(d) <= Number(m![2]));
  if (/light jain lunch/.test(t)) return open.some((d) => d.jainFriendly);
  if ((m = /dinner without dairy under (\d+)/.exec(t))) return open.some((d) => d.priceInr <= Number(m![1]));
  if (/chicken biryani for two/.test(t)) return open.some((d) => /chicken biryani/i.test(d.baseName));
  if (/jain food, gluten free/.test(t)) return open.length > 0;
  if ((m = /dessert under (\d+)/.exec(t))) return open.some((d) => cat.restaurants.get(d.restaurantId)!.cuisine === "Desserts" && d.priceInr <= Number(m![1]));
  return undefined;
}
