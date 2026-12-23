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
  "sea food": ["shellfish"],
  "peanut butter": ["peanut"],
  "pea nut": ["peanut"],
  "pea nuts": ["peanut"],
  "shell fish": ["shellfish"],
  cashewnut: ["tree_nut"],
  cashewnuts: ["tree_nut"],
  "cashew nut": ["tree_nut"],
  "cashew nuts": ["tree_nut"],
  "milk product": ["dairy"],
  "milk products": ["dairy"],
  "dairy product": ["dairy"],
  "dairy products": ["dairy"],
  buttermilk: ["dairy"],
  lassi: ["dairy"],
  khoya: ["dairy"],
  "soy milk": ["soy"],
  "pine nut": ["tree_nut"],
  "pine nuts": ["tree_nut"],
  crustacean: ["shellfish"],
  crustaceans: ["shellfish"],
};

const synonym = (words: string): readonly Allergen[] | undefined => (Object.hasOwn(SYNONYMS, words) ? SYNONYMS[words] : undefined);

export interface NormalizedAllergens {
  /** Canonical allergens the dataset tracks, deduplicated and sorted. */
  known: Allergen[];
  /** Words we could not map. Twiggy data does not track these, so we cannot guarantee them. */
  unknown: string[];
}

/** Folds width and accents like nameMentions does, so a stored word can still match a dish name. */
function clean(word: string): string {
  return word
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[-\s]+/g, " ")
    .replace(/[^a-z_ ]/g, "")
    .replace(/^(?:i am |im |i have (?:an? )?)?(?:(?:no|non|not|without|avoid|(?:allergic|allergy|allergies) to) )?/, "")
    .replace(/\b(?:allergy|allergic|intolerant|intolerance)\b/g, "")
    .replace(/\bfree$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Words around an allergen that name nothing themselves ("also dairy", "very allergic to milk"). */
const FILLER = new Set(["a", "all", "also", "am", "an", "any", "especially", "have", "i", "im", "mainly", "mostly", "my", "of", "really", "severely", "the", "to", "very"]);

/**
 * Reads a phrase word by word: allergen words map to what they name, and each run of other words
 * stays as one untracked name ("peanuts sesame" is peanut plus "sesame"). Reading too much here only blocks more.
 */
function readPhrase(phrase: string): { known: Allergen[]; rest: string[] } {
  const words = phrase.split(" ");
  const known: Allergen[] = [];
  const rest: string[] = [];
  let run: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const pair = synonym(`${words[i]} ${words[i + 1]}`);
    if (pair) i++;
    const hit = pair ?? synonym(words[i]);
    if (hit) {
      known.push(...hit);
      if (run.length) rest.push(run.join(" "));
      run = [];
    } else if (!FILLER.has(words[i])) run.push(words[i]);
  }
  if (run.length) rest.push(run.join(" "));
  return { known, rest };
}

export function normalizeAllergens(input: readonly string[]): NormalizedAllergens {
  const known = new Set<Allergen>();
  const unknown = new Set<string>();
  for (const raw of input.flatMap((entry) => entry.split(/[,;/&+]|\b(?:and|or)\b/i))) {
    const word = clean(raw);
    if (!word) {
      // Nothing matchable survived (another script, or only a word like "allergy"): keep it as given so the user still gets the "not tracked" warning.
      const kept = raw.normalize("NFKC").trim().toLowerCase();
      if (/\p{L}/u.test(kept)) unknown.add(kept);
      continue;
    }
    const { known: named, rest } = readPhrase(word);
    named.forEach((a) => known.add(a));
    (named.length ? rest : [word]).forEach((w) => unknown.add(w));
  }
  return {
    known: ALLERGENS.filter((a) => known.has(a)),
    unknown: [...unknown].sort(),
  };
}

/** Plain English singular: tomatoes, peaches, strawberries and mushrooms all reduce to one stem. */
function stem(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && /(?:[sxz]|ch|sh|o)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/**
 * Untracked allergens have no dataset field, so the only evidence is the dish name: true when
 * `allergen` appears in it as whole words, in singular or plural on either side ("mushrooms"
 * matches "Mushroom Soup" and the reverse). Accents, spaces, hyphens and underscores are ignored.
 */
export function nameMentions(dishName: string, allergen: string): boolean {
  const words = (s: string) =>
    s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(stem);
  const wanted = words(allergen);
  if (wanted.length === 0) return false;
  const name = words(dishName);
  return name.some((_, i) => wanted.every((w, j) => name[i + j] === w));
}

/** What the form shows for each allergen the menu data tags: a plain name, and what it includes. */
export const ALLERGEN_INFO: Record<Allergen, { name: string; includes: string }> = {
  peanut: { name: "Peanuts", includes: "peanuts, groundnuts, peanut butter" },
  tree_nut: { name: "Tree nuts", includes: "cashew, almond, walnut, pistachio" },
  dairy: { name: "Dairy", includes: "milk, cheese, paneer, butter, ghee, curd" },
  gluten: { name: "Gluten", includes: "wheat, maida, atta" },
  soy: { name: "Soy", includes: "soya beans, soy sauce" },
  egg: { name: "Egg", includes: "eggs and dishes made with egg" },
  shellfish: { name: "Shellfish", includes: "prawn, shrimp, crab, lobster" },
};
