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
  dahi: ["dairy"],
  doodh: ["dairy"],
  malai: ["dairy"],
  makhan: ["dairy"],
  mungfali: ["peanut"],
  "moong phali": ["peanut"],
  "dry fruit": ["tree_nut"],
  "dry fruits": ["tree_nut"],
};

const synonym = (words: string): readonly Allergen[] | undefined => (Object.hasOwn(SYNONYMS, words) ? SYNONYMS[words] : undefined);

export interface NormalizedAllergens {
  /** Canonical allergens the dataset tracks, deduplicated and sorted. */
  known: Allergen[];
  /** Words we could not map. Twiggy data does not track these, so we cannot guarantee them. */
  unknown: string[];
}

/** Folds width and accents like nameMentions does, so a stored word can still match a dish name. */
function clean(entry: string): string {
  return entry
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z_]+/g, " ")
    .replace(/\bfree\s*$/, "")
    .trim();
}

/** Words around an allergen that name nothing themselves ("I am very allergic to milk", "no nuts"). */
const FILLER = new Set(
  "a all allergic allergies allergy also am an any as at avoid bad be because cannot cant careful carefully dont eat especially from get have i im intolerance intolerant m mainly mild mostly my no non not of please really serious severe severely strong the to very without".split(" "),
);

/** An entry made only of these is a request, not an allergen ("severe allergy to sesame, please be careful"). */
const REQUEST_WORDS = new Set(["please", "be", "careful", "carefully"]);

/** Allergen words map to what they name; each run of other words is one untracked name ("peanuts sesame" is peanut plus "sesame"). */
function read(entry: string): { allergens: Allergen[]; names: string[] } {
  const words = clean(entry).split(" ");
  const allergens: Allergen[] = [];
  const names: string[] = [];
  let run: string[] = [];
  const endRun = () => {
    if (run.length) names.push(run.join(" "));
    run = [];
  };
  for (let i = 0; i < words.length; i++) {
    const pair = synonym(`${words[i]} ${words[i + 1]}`);
    if (pair) i++;
    const hit = pair ?? synonym(words[i]);
    if (hit) allergens.push(...hit);
    if (hit || FILLER.has(words[i])) endRun();
    else if (words[i]) run.push(words[i]);
  }
  endRun();
  return { allergens, names };
}

export function normalizeAllergens(input: readonly string[]): NormalizedAllergens {
  const known = new Set<Allergen>();
  const unknown = new Set<string>();
  for (const entry of input.flatMap((list) => list.split(/[,;/&+]|\b(?:and|or)\b/i))) {
    const { allergens, names } = read(entry);
    allergens.forEach((a) => known.add(a));
    names.forEach((name) => unknown.add(name));
    // Nothing readable (another script, or only a word like "allergy"): keep it as given so the user still gets the "not tracked" warning.
    const kept = entry.normalize("NFKC").trim().toLowerCase();
    if (!allergens.length && !names.length && /\p{L}/u.test(kept) && !clean(entry).split(" ").every((w) => REQUEST_WORDS.has(w))) unknown.add(kept);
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
