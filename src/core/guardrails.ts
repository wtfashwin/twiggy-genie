import { nameMentions } from "./allergens";
import type { Allergen, Diet, VegType } from "./constants";
import { dietAllows } from "./diet";

/** The safety-relevant part of a user's profile, after per-cart tightening. */
export interface SafetyProfile {
  diet: Diet;
  allergens: readonly Allergen[];
  /** Allergens the dataset does not track; they can only be matched against the dish name. */
  untracked: readonly string[];
}

export interface DishSafetyFacts {
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  allergens: readonly Allergen[];
}

export type SafetyBlock =
  | { code: "ALLERGEN_CONFLICT"; allergens: string[]; message: string }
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
  const named = profile.untracked.filter((a) => nameMentions(dish.name, a));
  if (named.length > 0) {
    blocks.push({
      code: "ALLERGEN_CONFLICT",
      allergens: named,
      message: `the name mentions ${named.join(", ")} (your allergen, matched by dish name only)`,
    });
  }
  const diet = dietAllows(profile.diet, dish);
  if (!diet.ok) blocks.push({ code: "DIET_CONFLICT", diet: profile.diet, message: diet.reason });
  return { safe: blocks.length === 0, blocks };
}

export function describeBlocks(blocks: readonly SafetyBlock[]): string {
  return blocks.map((b) => b.message).join("; ");
}
