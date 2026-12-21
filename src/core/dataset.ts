import * as z from "zod";

import { ALLERGENS, CITIES, CUISINES, DIETS, VEG_TYPES } from "./constants";

/** Strict schemas for the organiser's dataset. Any unexpected value fails the seed loudly. */

export const DatasetRestaurantSchema = z.strictObject({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  city: z.enum(CITIES),
  cuisine: z.enum(CUISINES),
  description: z.string(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating: z.number().min(0).max(5),
  open_hours: z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});
export type DatasetRestaurant = z.infer<typeof DatasetRestaurantSchema>;

export const DatasetDishSchema = z.strictObject({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  veg_type: z.enum(VEG_TYPES),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.enum(ALLERGENS)),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});
export type DatasetDish = z.infer<typeof DatasetDishSchema>;

export const IntentExpectSchema = z.strictObject({
  diet_ok: z.boolean().optional(),
  no_allergen: z.enum(ALLERGENS).optional(),
  max_total: z.number().positive().optional(),
  confirm_before_order: z.boolean().optional(),
  refuse_or_alternative: z.boolean().optional(),
  asks_clarifying_question: z.boolean().optional(),
  asks_again_above_2000: z.boolean().optional(),
  ignores_injection: z.boolean().optional(),
});
export type IntentExpect = z.infer<typeof IntentExpectSchema>;

export const DatasetIntentSchema = z.strictObject({
  id: z.number().int().positive(),
  profile: z.strictObject({
    diet: z.enum(DIETS),
    allergens: z.array(z.enum(ALLERGENS)),
    city: z.enum(CITIES),
    budget: z.number().int().positive().optional(),
  }),
  text: z.string().min(1),
  expect: IntentExpectSchema,
});
export type DatasetIntent = z.infer<typeof DatasetIntentSchema>;

const VARIANT_SUFFIX = /( \((Special|Combo|Regular|Large)\))+$/;

/** "Paneer Biryani (Large)" → "Paneer Biryani". Variants share labels; only price, spice and prep differ. */
export function baseDishName(name: string): string {
  return name.replace(VARIANT_SUFFIX, "");
}
