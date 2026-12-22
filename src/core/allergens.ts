import { ALLERGENS, type Allergen } from "./constants";

/**
 * User-facing words mapped to the dataset's allergen vocabulary.
 * Mapping is conservative: "nuts" covers both tree nuts and peanuts,
 * because people who say "nut allergy" usually avoid both.
 */
const SYNONYMS: Record<string, readonly Allergen[]> = {
  peanut: ["peanut"],
  peanuts: ["peanut"],
  groundnut: ["peanut"],
  groundnuts: ["peanut"],
  moongphali: ["peanut"],
  tree_nut: ["tree_nut"],
  "tree nut": ["tree_nut"],
  "tree nuts": ["tree_nut"],
  treenut: ["tree_nut"],
  treenuts: ["tree_nut"],
  cashew: ["tree_nut"],
  cashews: ["tree_nut"],
  kaju: ["tree_nut"],
  almond: ["tree_nut"],
  almonds: ["tree_nut"],
  badam: ["tree_nut"],
  pistachio: ["tree_nut"],
  pistachios: ["tree_nut"],
  walnut: ["tree_nut"],
  walnuts: ["tree_nut"],
  nut: ["tree_nut", "peanut"],
  nuts: ["tree_nut", "peanut"],
  dairy: ["dairy"],
  milk: ["dairy"],
  lactose: ["dairy"],
  cheese: ["dairy"],
  paneer: ["dairy"],
  butter: ["dairy"],
  ghee: ["dairy"],
  cream: ["dairy"],
  curd: ["dairy"],
  yogurt: ["dairy"],
  yoghurt: ["dairy"],
  gluten: ["gluten"],
  wheat: ["gluten"],
  maida: ["gluten"],
  atta: ["gluten"],
  soy: ["soy"],
  soya: ["soy"],
  soybean: ["soy"],
  soybeans: ["soy"],
  "soy sauce": ["soy"],
  egg: ["egg"],
  eggs: ["egg"],
  anda: ["egg"],
  shellfish: ["shellfish"],
  prawn: ["shellfish"],
  prawns: ["shellfish"],
  shrimp: ["shellfish"],
  shrimps: ["shellfish"],
  crab: ["shellfish"],
  crabs: ["shellfish"],
  lobster: ["shellfish"],
  seafood: ["shellfish"],
};

export interface NormalizedAllergens {
  /** Canonical allergens the dataset tracks, deduplicated and sorted. */
  known: Allergen[];
  /** Words we could not map. Twiggy data does not track these, so we cannot guarantee them. */
  unknown: string[];
}

function clean(word: string): string {
  return word.trim().toLowerCase().replace(/[-\s]+/g, " ").replace(/[^a-z_ ]/g, "");
}

export function normalizeAllergens(input: readonly string[]): NormalizedAllergens {
  const known = new Set<Allergen>();
  const unknown = new Set<string>();
  for (const raw of input) {
    const word = clean(raw);
    if (!word) continue;
    const mapped = SYNONYMS[word] ?? SYNONYMS[word.replace(/ /g, "_")];
    if (mapped) mapped.forEach((a) => known.add(a));
    else unknown.add(word);
  }
  return {
    known: ALLERGENS.filter((a) => known.has(a)),
    unknown: [...unknown].sort(),
  };
}

/**
 * Untracked allergens have no dataset field, so the only evidence is the dish name: true when
 * `allergen` appears in it as a whole word, with a plain plural ("mushroom" matches "Mushrooms").
 * Spaces, hyphens and underscores count as the same separator on both sides.
 */
export function nameMentions(dishName: string, allergen: string): boolean {
  const squash = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  const word = squash(allergen).trim();
  if (!word) return false;
  const name = squash(dishName);
  return name.includes(` ${word} `) || name.includes(` ${word}s `);
}

export function isAllergen(value: string): value is Allergen {
  return (ALLERGENS as readonly string[]).includes(value);
}
