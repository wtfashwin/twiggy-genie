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
   zyada bhi andar tak kam ghanta ghante aadha dedh half k hr hrs minimum each per away by pm km calories cal kcal
   gram grams mg star stars`.split(/\s+/),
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

// Caps a client wrote into the text instead of the fields. A wrong cap silently hides good dishes, so a
// number is rupees only next to a cap word ("under", "budget is", "ke andar", "max") and only with a rupee
// mark or at least 100 ("within 45" is no cap), and never when another unit follows ("10 km", "4 stars").
const NUMBER = String.raw`(?<![\d.,])(\d+(?:\.\d+)?)(?!\d|\.\d)`;
const OTHER_UNIT = String.raw`(?!\s*(?:min|hour|hr|h\b|ghant|km|kilomet|met|m\b|%|percent|star|people|person|pax|piece|pc|item|plate|serving|portion|cal|kcal|kj|g\b|gm|gram|kg|mg|mcg|ml|cc|lit|day|week|month|year|yr))`;
const PRICE = new RegExp(
  String.raw`(\b(?:under|below|less than|within|max(?:imum)?|up\s?to|budget|at most|no more than|not more than)(?:\s+(?:is|of|around|about)\b|\s*[:=])*\s*)?` +
    String.raw`(₹|\brs\b\.?|\binr\b)?\s*${NUMBER}(\s*k\b)?${OTHER_UNIT}(\s*(?:rs\b|rupees?\b|inr\b|\/-))?(\s*(?:ke andar|tak|se kam|or less|max(?:imum)?\b|budget\b))?`,
  "gi",
);
const HOURS = new RegExp(
  String.raw`(?:${NUMBER}|\b(an|one|ek|half(?: an?)?|aadha|dedh))\s*(?:hours?|hrs?|ghant[ae])\b(?:\s*(?:and\s*)?${NUMBER}[\s-]*min(?:ute)?s?\b)?`,
  "i",
);
const MINUTES = new RegExp(String.raw`${NUMBER}[\s-]*min(?:ute)?s?\b`, "i");
const WORD_HOURS: Record<string, number> = { an: 1, one: 1, ek: 1, half: 0.5, aadha: 0.5, dedh: 1.5 };

/** The tightest rupee cap in the text: "under ₹300", "my budget is 1,500", "2k tak", "Rs. 300 max". */
function priceCap(text: string): number | undefined {
  let cap: number | undefined;
  for (const [, before, mark, n, k, suffix, after] of text.matchAll(PRICE)) {
    const value = Number(n) * (k ? 1000 : 1);
    if ((before || after) && value > 0 && (mark || suffix || value >= 100)) cap = Math.min(cap ?? value, value);
  }
  return cap;
}

/** A delivery-time cap in minutes: "in 30 minutes", "1.5 hours", "1 hour 30 min", "aadha ghanta". */
function etaCap(text: string): number | undefined {
  const h = HOURS.exec(text);
  if (h) return Math.round(60 * (h[1] ? Number(h[1]) : WORD_HOURS[h[2]!.toLowerCase().split(" ")[0]!]!) + Number(h[3] ?? 0));
  const m = MINUTES.exec(text);
  return m ? Number(m[1]) : undefined;
}

export function parseQuery(query: string): ParsedQuery {
  const tokens = words(query);
  const out: ParsedQuery = { food: [], excludeAllergens: [], excludeOther: [] };
  const text = query.replace(/(?<=\d),(?=\d{2,3}(?!\d))/g, ""); // "₹1,500" and "1,50,000", not "1,5 hours"
  out.maxPrice = priceCap(text);
  out.maxEtaMinutes = etaCap(text) || undefined;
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
        if (MODIFIERS.has(w) || STOP.has(w) || NEGATORS.has(w) || /^\d/.test(w)) break;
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
    else if (STOP.has(t) || /^\d/.test(t) || t.length < 2) continue;
    else out.food.push(singular(t));
  }

  const mapped = normalizeAllergens(negated);
  out.excludeAllergens = mapped.known;
  out.excludeOther = mapped.unknown;
  out.food = [...new Set(out.food)];
  return out;
}
