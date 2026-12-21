// Domain constants shared by every layer. Pure data, no imports.

export const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"] as const;
export type Allergen = (typeof ALLERGENS)[number];

export const DIETS = ["veg", "eggetarian", "jain", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

export const CUISINES = [
  "Biryani",
  "Chinese",
  "Desserts",
  "Healthy",
  "North Indian",
  "Seafood",
  "South Indian",
  "Street Food",
] as const;
export type Cuisine = (typeof CUISINES)[number];

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
export type City = (typeof CITIES)[number];

/** Orders above this total always need a second, explicit confirmation. */
export const HIGH_VALUE_THRESHOLD_INR = 2000;
/** A preview's confirmation id is valid for this long. */
export const CONFIRMATION_TTL_MS = 10 * 60 * 1000;
export const MAX_QTY_PER_LINE = 50;
/** Restaurants farther than this from the delivery address cannot deliver. */
export const DELIVERY_RADIUS_KM = 15;
/** City travel speed of 20 km/h, expressed as minutes per kilometre. */
export const TRAVEL_MINUTES_PER_KM = 3;

export const DATASET_URL =
  "https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip";
export const DATASET_SHA256 = "c05d33d4d9099778d618b759b38c6c995690047e83b50cb12ba56ad35ce5c68f";
