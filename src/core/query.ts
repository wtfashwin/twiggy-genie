import { normalizeAllergens } from "./allergens";
import type { Allergen } from "./constants";
import { singular, words } from "./text";

/** What a free-text search query asks for, after removing filler words. */
export interface ParsedQuery {
  /** Food words a dish must match (singularised). */
  food: string[];
  /** Allergens the query rules out: "no peanuts", "dairy free", "allergic to prawns". */
  excludeAllergens: Allergen[];
  /** Other ruled-out words ("no onion"). Reported back; the dataset cannot filter on them. */
  excludeOther: string[];
  spice?: "hot" | "mild";
  /** "under ₹300", "max 250", "300 ke andar": a price cap per dish, for clients that put it in the text. */
  maxPrice?: number;
  /** "in 30 minutes", "45 min mein", "within an hour". */
  maxEtaMinutes?: number;
  sort?: "price" | "eta" | "rating";
  veg?: true;
  jain?: true;
}

const STOP = new Set(
  `i im me my mine we us our want wanna would like love to order get got some something anything a an the for from
   with under below within less than more max maximum upto up please pls food dish dishes meal meals near nearby in at
   of and or that which arrive arrives arriving arrival delivered deliver delivery minute minutes min mins hour hours rs
   inr rupee rupees bucks around about can could you give show find need needs craving crave hungry tonight today now
   lunch dinner is are be am it its this these those one two three four five six seven eight nine ten plate plates
   portion portions piece pieces also too just only so very really much many lot lots bit little kind sort type place
   restaurant restaurants option options quantity qty people person family friend friends myself home office else
   other another same usual again repeat what whats how any good nice tasty yummy delicious something
   kuch chahiye mujhe mera mere meri de do dena karo kar wala wali khana khaana aur ya se ke ka ki mein hai hain thoda
   zyada bhi`.split(/\s+/),
);
const NEGATORS = new Set(["no", "not", "without", "avoid", "dont", "nothing", "allergic", "allergy", "except", "exclude", "nahi", "bina", "skip"]);
const CONNECTORS = new Set(["and", "or", "nor", "any", "to", "of", "the"]);
const HOT = new Set(["spicy", "spice", "hot", "teekha", "tikha", "fiery", "chatpata"]);
const SOFTENERS = new Set(["less", "not", "non", "low", "mild", "no"]);
const MILD = new Set(["mild", "bland"]);
const CHEAP = new Set(["cheap", "cheapest", "budget", "affordable", "sasta", "economical", "inexpensive"]);
const FAST = new Set(["quick", "quickest", "fast", "fastest", "jaldi", "asap", "soon", "hurry", "express"]);
const BEST = new Set(["best", "top", "popular", "highest", "rated", "famous"]);
const VEG = new Set(["veg", "vegetarian", "veggie", "shakahari", "pure"]);
const MODIFIERS = new Set([...HOT, ...MILD, ...CHEAP, ...FAST, ...BEST, ...VEG, "jain", "free"]);

// Rupee amounts after a cap word, or before a Hinglish one ("300 ke andar", "₹250 tak"). A number
// followed by another unit ("within 10 km", "under 30 minutes", "max 20%") is not a price.
const NOT_RUPEES = String.raw`(?!\s*(?:min|hour|hr|km|kilomet|%|percent|star|people|person|piece|pc|item|plate|ghant))`;
const PRICE_CAP = new RegExp(
  String.raw`(?:under|below|less than|within|max|upto|up to|budget)\s*(?:rs\.?|inr|₹)?\s*(\d{2,5})\b${NOT_RUPEES}|(?:rs\.?|₹)?\s*(\d{2,5})\b${NOT_RUPEES}\s*(?:rs|rupees|inr)?\s*(?:ke andar|tak|se kam|or less)`,
  "i",
);
const MINUTES = /(\d{1,3})\s*(?:min|mins|minute|minutes)\b/i;
const HOURS = /(\d{1,2}|an|one|ek)\s*(?:hour|hours|hr|hrs|ghanta|ghante)\b/i;

export function parseQuery(query: string): ParsedQuery {
  const tokens = words(query);
  const out: ParsedQuery = { food: [], excludeAllergens: [], excludeOther: [] };
  const price = PRICE_CAP.exec(query);
  if (price) out.maxPrice = Number(price[1] ?? price[2]);
  const minutes = MINUTES.exec(query);
  const hours = HOURS.exec(query);
  if (minutes) out.maxEtaMinutes = Number(minutes[1]);
  else if (/half (?:an )?hour|aadha ghanta/i.test(query)) out.maxEtaMinutes = 30;
  else if (hours) out.maxEtaMinutes = 60 * (Number(hours[1]) || 1);
  const negated: string[] = [];
  const skip = new Set<number>();

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const next = tokens[i + 1];
    // "less spicy", "not spicy", "non spicy", "no spice" → mild.
    if (SOFTENERS.has(t) && next && HOT.has(next)) {
      out.spice = "mild";
      skip.add(i).add(i + 1);
      continue;
    }
    // "non veg" / "non-veg" is a cuisine preference, not a veg filter.
    if (t === "non" && next && VEG.has(next)) {
      skip.add(i).add(i + 1);
      continue;
    }
    // "dairy free", "nut-free".
    if (next === "free" && !MODIFIERS.has(t)) {
      negated.push(t);
      skip.add(i).add(i + 1);
      continue;
    }
    // "no peanuts", "without dairy and gluten", "allergic to prawns".
    if (NEGATORS.has(t)) {
      skip.add(i);
      let j = i + 1;
      while (j < tokens.length && j <= i + 4) {
        const w = tokens[j]!;
        if (CONNECTORS.has(w)) {
          skip.add(j++);
          continue;
        }
        if (MODIFIERS.has(w) || STOP.has(w) || NEGATORS.has(w) || /^\d+$/.test(w)) break;
        negated.push(w);
        skip.add(j++);
      }
    }
  }

  for (let i = 0; i < tokens.length; i++) {
    if (skip.has(i)) continue;
    const t = tokens[i]!;
    if (HOT.has(t)) out.spice ??= "hot";
    else if (MILD.has(t)) out.spice = "mild";
    else if (CHEAP.has(t)) out.sort = "price";
    else if (FAST.has(t)) out.sort ??= "eta";
    else if (BEST.has(t)) out.sort ??= "rating";
    else if (VEG.has(t)) out.veg = true;
    else if (t === "jain") out.jain = true;
    else if (t === "nonveg") continue;
    else if (STOP.has(t) || /^\d+$/.test(t) || t.length < 2) continue;
    else out.food.push(singular(t));
  }

  const mapped = normalizeAllergens(negated);
  out.excludeAllergens = mapped.known;
  out.excludeOther = mapped.unknown;
  out.food = [...new Set(out.food)];
  return out;
}
