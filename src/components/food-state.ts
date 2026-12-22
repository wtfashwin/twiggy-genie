import { CUSTOM_ALLERGEN_MAX_LENGTH, CUSTOM_ALLERGENS_MAX } from "@/core/constants";
import { ALLERGEN_INFO, normalizeAllergens } from "@/core/allergens";

export interface FoodValue {
  /** Empty until the user picks one: food not set yet is shown as such, never as a guessed diet. */
  diet: string;
  /** The allergens the menu data tags. */
  allergens: string[];
  /** Allergies the user typed, already in the form the server stores (lower case words). */
  custom: string[];
  budget: string;
}

export interface AddResult {
  allergens: string[];
  custom: string[];
  /** Set when nothing was added. Says what to do next. */
  error?: string;
  /** Set when the word was understood as a tracked allergy and switched on instead. */
  note?: string;
}

export const customCopy = {
  empty: "Type an allergy first.",
  letters: "Use letters only, for example mushroom.",
  tooLong: `Keep it to ${CUSTOM_ALLERGEN_MAX_LENGTH} letters or fewer.`,
  full: `You can add up to ${CUSTOM_ALLERGENS_MAX} of your own. Remove one to add another.`,
  already: "That one is already on your list.",
  tracked: (names: string) => `We already track that: ${names}. It is switched on.`,
};

/** Adds one typed allergy. A word we track (like "peanuts") switches the tracked one on instead of becoming a custom one. */
export function addCustomAllergen(value: Pick<FoodValue, "allergens" | "custom">, text: string): AddResult {
  const keep = { allergens: value.allergens, custom: value.custom };
  const raw = text.trim();
  if (!raw) return { ...keep, error: customCopy.empty };
  if (raw.length > CUSTOM_ALLERGEN_MAX_LENGTH) return { ...keep, error: customCopy.tooLong };
  const { known, unknown } = normalizeAllergens([raw]);
  if (known.length > 0) {
    const allergens = [...new Set([...value.allergens, ...known])];
    return { allergens, custom: value.custom, note: customCopy.tracked(known.map((a) => ALLERGEN_INFO[a].name).join(", ")) };
  }
  const word = unknown[0];
  if (!word) return { ...keep, error: customCopy.letters };
  if (value.custom.includes(word)) return { ...keep, error: customCopy.already };
  if (value.custom.length >= CUSTOM_ALLERGENS_MAX) return { ...keep, error: customCopy.full };
  return { allergens: value.allergens, custom: [...value.custom, word] };
}

/** Identifies the allergy list a message was written about. */
export const foodKey = (v: Pick<FoodValue, "allergens" | "custom">): string => `${[...v.allergens].sort().join(",")}|${[...v.custom].sort().join(",")}`;

/** A message belongs to one version of the list: once the list changes, the message no longer applies. */
export function liveMessage(msg: { error?: string; note?: string; at: string }, value: Pick<FoodValue, "allergens" | "custom">): { error?: string; note?: string } {
  return msg.at === foodKey(value) ? { error: msg.error, note: msg.note } : {};
}

const sorted = (xs: readonly string[]) => [...xs].sort().join(",");

/** True when the food part of the form differs from what is saved. */
export function foodChanged(a: FoodValue, b: FoodValue): boolean {
  return a.diet !== b.diet || a.budget !== b.budget || sorted(a.allergens) !== sorted(b.allergens) || sorted(a.custom) !== sorted(b.custom);
}

/** The whole profile form against the saved one: food, place, or a fresh pick. Drives the save bar. */
export function profileChanged<T extends FoodValue & { city: string; addressLine: string; pick?: unknown }>(form: T, saved: T): boolean {
  return foodChanged(form, saved) || form.city !== saved.city || form.addressLine !== saved.addressLine || form.pick !== undefined;
}

/** The welcome line shows after sign-up until the first save here, and while food is still unset. Edits after a save never bring it back. */
export const showWelcome = (v: { fromSignup: boolean; savedHere: boolean; foodSet: boolean }): boolean => (v.fromSignup && !v.savedHere) || !v.foodSet;
