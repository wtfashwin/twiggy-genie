// Domain constants shared by every layer. Pure data, no imports.

export const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"] as const;
export type Allergen = (typeof ALLERGENS)[number];

export const DIETS = ["veg", "eggetarian", "jain", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

/** A group order is open while friends can join and add, then closed (host ended it, or it expired) or placed. */
export const GROUP_STATUSES = ["open", "closed", "placed"] as const;
export type GroupStatus = (typeof GROUP_STATUSES)[number];

export const GROUP_ROLES = ["host", "member"] as const;
export type GroupRole = (typeof GROUP_ROLES)[number];

export const GROUP_CLOSED_REASONS = ["host_closed", "expired", "placed"] as const;
export type GroupClosedReason = (typeof GROUP_CLOSED_REASONS)[number];

/** Members in one group, the host included. Equals the group_orders_max_members_chk literals. */
export const GROUP_MEMBERS_MIN = 2;
export const GROUP_MEMBERS_MAX = 10;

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
/** The city a new account starts in when sign-up sends no profile. */
export const DEFAULT_CITY: City = "Bengaluru";

export const DATASET_URL =
  "https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip";
export const DATASET_SHA256 = "c05d33d4d9099778d618b759b38c6c995690047e83b50cb12ba56ad35ce5c68f";

/** Largest stored budget: fits int4 and exceeds any real order. Equals the profiles_budget_chk literal. */
export const MAX_BUDGET_INR = 1_000_000;

/** Longest "flat, street or landmark" line. Equals the profiles_addr_line_chk literal. */
export const ADDRESS_LINE_MAX = 200;

// Product rules, not deployment settings: the server checks them and the forms show them.
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 200;

// Allergies the user types themselves ("Add your own"). The server rejects more than this; the form shows the caps.
export const CUSTOM_ALLERGENS_MAX = 10;
export const CUSTOM_ALLERGEN_MAX_LENGTH = 30;
/** What an eval token request may list: far above any real profile, far below what could fill the database. */
export const EVAL_ALLERGENS_MAX = 50;
export const EVAL_ALLERGEN_MAX_LENGTH = 100;

// Location form rules shared by the place search route and the picker.
export const SEARCH_QUERY_MIN = 3;
export const SEARCH_QUERY_MAX = 80;
/** The address line counter appears once this many characters are typed. */
export const ADDRESS_LINE_COUNTER_FROM = 150;
/** How long the browser may take to find the user before the picker says so. */
export const GEOLOCATION_TIMEOUT_MS = 10_000;
/** The browser's own timeout starts only after the person answers its prompt. This extra wait ends "Finding you" if they never do. */
export const GEOLOCATION_WATCHDOG_MARGIN_MS = 2_000;
/** A repeated pick waits this long, so quick taps send one check. */
export const RESOLVE_DEBOUNCE_MS = 300;

/** A chat keeps only this many of the newest messages: the browser stores no more, and the server reads no more. */
export const MAX_CHAT_MESSAGES = 60;
