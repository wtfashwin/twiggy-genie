import { DIETS, type Diet, type VegType } from "./constants";

/** Stricter diets have a higher rank. Constraints may only move up this ladder. */
const STRICTNESS: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

export function stricterDiet(a: Diet, b: Diet): Diet {
  return STRICTNESS[a] >= STRICTNESS[b] ? a : b;
}

export function isAtLeastAsStrict(candidate: Diet, baseline: Diet): boolean {
  return STRICTNESS[candidate] >= STRICTNESS[baseline];
}

export interface DietFacts {
  vegType: VegType;
  jainFriendly: boolean;
}

export type DietVerdict = { ok: true } | { ok: false; reason: string };

export function dietAllows(diet: Diet, dish: DietFacts): DietVerdict {
  switch (diet) {
    case "nonveg":
      return { ok: true };
    case "eggetarian":
      return dish.vegType === "nonveg" ? { ok: false, reason: "contains meat or fish (eggetarian diet)" } : { ok: true };
    case "veg":
      if (dish.vegType === "nonveg") return { ok: false, reason: "contains meat or fish (vegetarian diet)" };
      if (dish.vegType === "egg") return { ok: false, reason: "contains egg (vegetarian diet)" };
      return { ok: true };
    case "jain":
      if (dish.vegType === "nonveg") return { ok: false, reason: "contains meat or fish (Jain diet)" };
      if (dish.vegType === "egg") return { ok: false, reason: "contains egg (Jain diet)" };
      if (!dish.jainFriendly) return { ok: false, reason: "not Jain-friendly (Jain diet)" };
      return { ok: true };
  }
}

const DIET_ALIASES: Record<string, Diet> = {
  veg: "veg",
  vegetarian: "veg",
  jain: "jain",
  eggetarian: "eggetarian",
  egg: "eggetarian",
  ovo: "eggetarian",
  "ovo vegetarian": "eggetarian",
  nonveg: "nonveg",
  "non veg": "nonveg",
  non_veg: "nonveg",
  "non vegetarian": "nonveg",
  nonvegetarian: "nonveg",
};

export function parseDiet(value: string): Diet | undefined {
  const key = value.trim().toLowerCase().replace(/-/g, " ").replace(/\s+/g, " ");
  return DIET_ALIASES[key] ?? (DIETS as readonly string[]).find((d) => d === key) as Diet | undefined;
}
