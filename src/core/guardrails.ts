import type { Allergen, Diet, VegType } from "./constants";
import { dietAllows } from "./diet";

/** The safety-relevant part of a user's profile, after per-cart tightening. */
export interface SafetyProfile {
  diet: Diet;
  allergens: readonly Allergen[];
}

export interface DishSafetyFacts {
  vegType: VegType;
  jainFriendly: boolean;
  allergens: readonly Allergen[];
}

export type SafetyBlock =
  | { code: "ALLERGEN_CONFLICT"; allergens: Allergen[]; message: string }
  | { code: "DIET_CONFLICT"; diet: Diet; message: string };

export interface SafetyVerdict {
  safe: boolean;
  blocks: SafetyBlock[];
}

/**
 * The single source of truth for "may this user eat this dish".
 * Every layer (search, menu, add, preview, place) calls this function.
 */
export function checkDishSafety(profile: SafetyProfile, dish: DishSafetyFacts): SafetyVerdict {
  const blocks: SafetyBlock[] = [];
  const hits = dish.allergens.filter((a) => profile.allergens.includes(a));
  if (hits.length > 0) {
    blocks.push({
      code: "ALLERGEN_CONFLICT",
      allergens: hits,
      message: `contains ${hits.map((a) => a.replace("_", " ")).join(", ")} (your allergen)`,
    });
  }
  const diet = dietAllows(profile.diet, dish);
  if (!diet.ok) blocks.push({ code: "DIET_CONFLICT", diet: profile.diet, message: diet.reason });
  return { safe: blocks.length === 0, blocks };
}

export function describeBlocks(blocks: readonly SafetyBlock[]): string {
  return blocks.map((b) => b.message).join("; ");
}
