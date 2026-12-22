import * as z from "zod";

import type { ConstraintsView } from "./schemas";

/** Runner-up dishes shown under a preview. Two keep the card short and the choice easy. */
export const MAX_CHOICES = 2;

export const ChoiceSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  price_inr: z.number(),
  rating: z.number(),
  eta_minutes: z.number(),
  spice_level: z.number(),
});
export type Choice = z.infer<typeof ChoiceSchema>;

/** The "data-alternatives" part: other dishes the user can swap in for the one in the previewed cart. */
export const AlternativesSchema = z.object({
  replaces: z.object({ dish_id: z.string(), name: z.string() }),
  quantity: z.number(),
  options: z.array(ChoiceSchema).max(MAX_CHOICES),
});
export type Alternatives = z.infer<typeof AlternativesSchema>;

/** Rating first, then the lower price: the order Genie uses to pick the dish in the first place. */
export const byRatingThenPrice = (a: Choice, b: Choice) => b.rating - a.rating || a.price_inr - b.price_inr;

/** The best runner-ups from `candidates`, for a cart of `quantity` of `inCart`. Each must fit the user's stated limits at that quantity. */
export function runnerUps(candidates: readonly Choice[], inCart: string, quantity: number, limits: Pick<ConstraintsView, "max_total_inr" | "max_eta_minutes">): Choice[] {
  const seen = new Set([inCart]);
  return candidates
    .filter((c) => !seen.has(c.dish_id) && seen.add(c.dish_id))
    .filter((c) => c.price_inr * quantity <= (limits.max_total_inr ?? Infinity) && c.eta_minutes <= (limits.max_eta_minutes ?? Infinity))
    .sort(byRatingThenPrice)
    .slice(0, MAX_CHOICES);
}
