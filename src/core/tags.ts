import { CUISINES, type Cuisine } from "./constants";
import { normalize, singular, words } from "./text";

/**
 * Extra search words per base dish. The dataset has 46 base dishes, so a
 * curated map beats any fuzzy model on precision. Spice is not a tag: it is
 * a numeric field and filtered as one.
 */
export const DISH_TAGS: Readonly<Record<string, readonly string[]>> = {
  "Egg Biryani": ["rice", "anda"],
  "Hyderabadi Chicken Biryani": ["chicken biryani", "rice", "murgh"],
  "Mutton Biryani": ["lamb", "goat", "rice", "gosht"],
  "Paneer Biryani": ["rice", "cottage cheese"],
  "Veg Dum Biryani": ["vegetable", "rice"],
  "Chilli Paneer": ["chili", "indo chinese"],
  "Egg Fried Rice": ["anda"],
  "Kung Pao Chicken": ["kungpao"],
  "Schezwan Fried Rice": ["szechuan", "sichuan"],
  "Veg Hakka Noodles": ["chowmein", "chow mein", "vegetable"],
  "Veg Manchurian": ["gobi manchurian", "indo chinese", "vegetable"],
  "Chocolate Brownie": ["dessert", "cake", "sweet"],
  "Fruit Custard": ["dessert", "sweet"],
  "Gulab Jamun": ["dessert", "sweet", "mithai"],
  "Peanut Chikki": ["dessert", "sweet", "brittle"],
  Rasmalai: ["dessert", "sweet", "mithai", "ras malai"],
  "Grilled Chicken Bowl": ["healthy", "protein", "salad"],
  "Millet Khichdi": ["healthy", "khichri", "comfort"],
  "Paneer Tikka Salad": ["healthy", "protein"],
  "Quinoa Salad": ["healthy"],
  "Sprouts Chaat": ["healthy", "salad"],
  "Aloo Paratha": ["paratha", "potato", "bread", "breakfast"],
  "Butter Chicken": ["murgh makhani", "curry", "chicken curry"],
  "Chole Bhature": ["chana", "chickpea", "bhatura"],
  "Dal Makhani": ["daal", "lentil", "curry"],
  "Jeera Rice": ["cumin"],
  "Kadai Paneer": ["karahi", "curry", "paneer curry"],
  "Paneer Butter Masala": ["paneer makhani", "curry", "paneer curry"],
  "Rogan Josh": ["mutton", "lamb", "curry", "kashmiri"],
  "Crab Masala": ["seafood", "curry"],
  "Fish Fry": ["seafood", "fried fish"],
  "Prawn Curry": ["shrimp", "seafood", "curry"],
  "Veg Thali (Coastal)": ["meal", "coastal", "vegetable"],
  "Chettinad Chicken": ["chicken curry", "curry"],
  "Idli Sambar": ["idly", "breakfast", "tiffin"],
  "Lemon Rice": ["chitranna"],
  "Masala Dosa": ["dosai", "breakfast", "tiffin"],
  "Medu Vada": ["vadai", "breakfast", "tiffin"],
  "Mysore Masala Dosa": ["dosai", "breakfast", "tiffin"],
  "Rava Upma": ["breakfast", "tiffin"],
  "Bhel Puri": ["chaat", "snack"],
  "Chicken Kathi Roll": ["wrap", "frankie"],
  Dabeli: ["snack"],
  "Pani Puri": ["golgappa", "puchka", "gol gappa", "chaat", "snack"],
  "Pav Bhaji": ["snack"],
  "Vada Pav": ["snack", "burger"],
};

export const CUISINE_WORDS: Readonly<Record<Cuisine, readonly string[]>> = {
  Biryani: ["biryani", "biriyani", "briyani"],
  Chinese: ["chinese", "indo chinese", "indochinese"],
  Desserts: ["dessert", "sweet", "mithai"],
  Healthy: ["healthy", "salad", "light", "diet food"],
  "North Indian": ["north indian", "punjabi", "mughlai"],
  Seafood: ["seafood", "sea food", "coastal"],
  "South Indian": ["south indian", "tiffin", "udupi"],
  "Street Food": ["street food", "chaat", "snack"],
};

/** Maps free text such as "chinese", "South-Indian" or "desserts" to a dataset cuisine. */
export function parseCuisine(text: string): Cuisine | undefined {
  const n = words(text).map(singular).join(" ");
  if (!n) return undefined;
  for (const cuisine of CUISINES) {
    if (normalize(cuisine) === n) return cuisine;
    if (CUISINE_WORDS[cuisine].some((w) => words(w).map(singular).join(" ") === n)) return cuisine;
  }
  return undefined;
}

const wordCache = new Map<string, Set<string>>();

/** Every searchable word for a dish: its base name, its tags and its restaurant's cuisine, singularised. */
export function dishWords(baseName: string, cuisine: Cuisine): Set<string> {
  const key = `${baseName}|${cuisine}`;
  let set = wordCache.get(key);
  if (!set) {
    const phrases = [baseName, ...(DISH_TAGS[baseName] ?? []), cuisine, ...CUISINE_WORDS[cuisine]];
    set = new Set(phrases.flatMap((p) => words(p).map(singular)));
    wordCache.set(key, set);
  }
  return set;
}
