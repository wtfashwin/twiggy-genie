// Relative imports only: drizzle-kit loads this file outside the Next.js toolchain.
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { ADDRESS_LINE_MAX, ALLERGENS, CITIES, CUISINES, DIETS, GROUP_CLOSED_REASONS, GROUP_MEMBERS_MAX, GROUP_MEMBERS_MIN, GROUP_ROLES, GROUP_STATUSES, MAX_BUDGET_INR, VEG_TYPES, type Allergen, type Diet } from "../../core/constants";
import type { EtaBreakdown } from "../../core/eta";
import type { Schedule } from "../../core/simulator";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const emptyTextArray = sql`'{}'::text[]`;
/** `'a', 'b'` for a CHECK list, from the constant the code uses, so the two cannot drift. */
const literals = (values: readonly string[]) => sql.join(values.map((v) => sql.raw(`'${v}'`)), sql`, `);

export const users = pgTable(
  "users",
  {
    id: text("id").primaryKey(),
    /** Null for users created by POST /api/eval/token. */
    email: text("email").unique(),
    passwordHash: text("password_hash"),
    displayName: text("display_name"),
    isEval: boolean("is_eval").notNull().default(false),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  // The cleanup job removes old test users; only they need this index.
  (t) => [
    index("users_eval_created_idx").on(t.createdAt).where(sql`${t.isEval}`),
    // Login looks the email up in lower case; a mixed-case row would be unreachable.
    check("users_email_lower_chk", sql`${t.email} is null or ${t.email} = lower(${t.email})`),
    // A password needs an email to log in with. Test users have neither; future Google users have an email and no password.
    check("users_password_needs_email_chk", sql`${t.passwordHash} is null or ${t.email} is not null`),
  ],
);

export const profiles = pgTable(
  "profiles",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    diet: text("diet", { enum: DIETS }).notNull(),
    allergens: text("allergens", { enum: ALLERGENS }).array().notNull().default(emptyTextArray),
    /** Allergens the user named that the Twiggy dataset does not track. We warn instead of pretending to filter. */
    untrackedAllergens: text("untracked_allergens").array().notNull().default(emptyTextArray),
    budgetInr: integer("budget_inr"),
    city: text("city", { enum: CITIES }).notNull(),
    addressLabel: text("address_label").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    /** Optional "flat, street or landmark" the user typed. Cleaned of control characters before it is stored. */
    addressLine: text("address_line"),
    /** H3 cell (res 8, about a neighbourhood) of lat/lng. Null until the db-setup backfill reaches a legacy row; reads recompute it. */
    h3Cell: text("h3_cell"),
    /** Null until the user first saves diet or allergies. Until then the stored diet is "nonveg" (no restriction) and the app says food is not set. */
    foodSetAt: ts("food_set_at"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("profiles_h3_idx").on(t.h3Cell),
    check("profiles_budget_chk", sql`${t.budgetInr} is null or ${t.budgetInr} between 1 and ${sql.raw(String(MAX_BUDGET_INR))}`),
    check("profiles_lat_chk", sql`${t.lat} between -90 and 90`),
    check("profiles_lng_chk", sql`${t.lng} between -180 and 180`),
    check("profiles_addr_line_chk", sql`${t.addressLine} is null or char_length(${t.addressLine}) between 1 and ${sql.raw(String(ADDRESS_LINE_MAX))}`),
    check("profiles_h3_chk", sql`${t.h3Cell} is null or ${t.h3Cell} ~ '^[0-9a-f]{15}$'`),
    check("profiles_diet_chk", sql`${t.diet} in (${literals(DIETS)})`),
    check("profiles_city_chk", sql`${t.city} in (${literals(CITIES)})`),
    check("profiles_allergens_chk", sql`${t.allergens} <@ array[${literals(ALLERGENS)}]::text[]`),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    idHash: text("id_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: ts("expires_at").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("sessions_user_idx").on(t.userId), index("sessions_expires_idx").on(t.expiresAt)],
);

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** SHA-256 of the raw token. The raw token is shown once and never stored. */
    tokenHash: text("token_hash").notNull().unique(),
    label: text("label").notNull(),
    /** First characters of the raw token, for display in the token list. */
    prefix: text("prefix").notNull(),
    expiresAt: ts("expires_at"),
    revokedAt: ts("revoked_at"),
    lastUsedAt: ts("last_used_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("api_tokens_user_idx").on(t.userId), index("api_tokens_expires_idx").on(t.expiresAt)],
);

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    city: text("city", { enum: CITIES }).notNull(),
    cuisine: text("cuisine", { enum: CUISINES }).notNull(),
    /** Exactly as shipped in the dataset. Never sent to a model. */
    descriptionRaw: text("description_raw").notNull(),
    /** Raw description with sentences aimed at AI agents removed. */
    descriptionClean: text("description_clean").notNull(),
    injectionFlags: text("injection_flags").array().notNull().default(emptyTextArray),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    rating: real("rating").notNull(),
    openHours: text("open_hours").notNull(),
    isOpen: boolean("is_open").notNull(),
    priceBand: integer("price_band").notNull(),
  },
  (t) => [
    index("restaurants_city_idx").on(t.city),
    check("restaurants_city_chk", sql`${t.city} in (${literals(CITIES)})`),
    check("restaurants_cuisine_chk", sql`${t.cuisine} in (${literals(CUISINES)})`),
  ],
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    name: text("name").notNull(),
    baseName: text("base_name").notNull(),
    vegType: text("veg_type", { enum: VEG_TYPES }).notNull(),
    jainFriendly: boolean("jain_friendly").notNull(),
    spiceLevel: integer("spice_level").notNull(),
    allergens: text("allergens", { enum: ALLERGENS }).array().notNull(),
    priceInr: integer("price_inr").notNull(),
    prepMinutes: integer("prep_minutes").notNull(),
    rating: real("rating").notNull(),
  },
  (t) => [
    index("dishes_restaurant_idx").on(t.restaurantId),
    check("dishes_veg_type_chk", sql`${t.vegType} in (${literals(VEG_TYPES)})`),
    check("dishes_allergens_chk", sql`${t.allergens} <@ array[${literals(ALLERGENS)}]::text[]`),
    check("dishes_price_chk", sql`${t.priceInr} >= 0`),
  ],
);

/**
 * Operational stock state, kept apart from the seeded catalogue so re-seeding never resets it.
 * A row means the dish is sold out; no rows means everything is available.
 */
export const soldOutDishes = pgTable("sold_out_dishes", {
  dishId: text("dish_id")
    .primaryKey()
    .references(() => dishes.id),
  since: ts("since").notNull().defaultNow(),
  note: text("note"),
});

/** Limits the user stated for the current order. They add to the profile and never relax it. */
export interface CartConstraints {
  maxTotalInr?: number;
  maxEtaMinutes?: number;
  diet?: Diet;
  excludeAllergens?: Allergen[];
}

export const carts = pgTable("carts", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").references(() => restaurants.id),
  /** Incremented on every change. A confirmation is valid only for the version it was issued for. */
  version: integer("version").notNull().default(0),
  constraints: jsonb("constraints").$type<CartConstraints>().notNull().default({}),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const cartItems = pgTable(
  "cart_items",
  {
    userId: text("user_id")
      .notNull()
      .references(() => carts.userId, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    qty: integer("qty").notNull(),
    addedAt: ts("added_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.dishId] }), check("cart_items_qty_chk", sql`${t.qty} > 0`)],
);

/** A group order's own state. The cart being filled is the host's normal cart; members and who added what live in the two tables below. */
export const groupOrders = pgTable(
  "group_orders",
  {
    id: text("id").primaryKey(),
    hostId: text("host_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** SHA-256 of the raw link token. Null once the link is revoked: nobody can join, members stay. */
    tokenHash: text("token_hash").unique(),
    status: text("status").notNull().default("open"),
    maxMembers: integer("max_members").notNull(),
    expiresAt: ts("expires_at").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    closedAt: ts("closed_at"),
    closedReason: text("closed_reason"),
  },
  (t) => [
    // A host runs one open group at a time.
    uniqueIndex("group_orders_one_open_per_host_idx").on(t.hostId).where(sql`${t.status} = 'open'`),
    index("group_orders_open_expiry_idx").on(t.expiresAt).where(sql`${t.status} = 'open'`),
    index("group_orders_closed_idx").on(t.closedAt).where(sql`${t.status} <> 'open'`),
    check("group_orders_status_chk", sql`${t.status} in (${literals(GROUP_STATUSES)})`),
    check("group_orders_closed_reason_chk", sql`${t.closedReason} is null or ${t.closedReason} in (${literals(GROUP_CLOSED_REASONS)})`),
    check("group_orders_max_members_chk", sql`${t.maxMembers} between ${sql.raw(String(GROUP_MEMBERS_MIN))} and ${sql.raw(String(GROUP_MEMBERS_MAX))}`),
  ],
);

/** The user id is the key: a person is in at most one active group, host included. Rows go when the group ends or the member leaves. */
export const groupMembers = pgTable(
  "group_members",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    groupId: text("group_id")
      .notNull()
      .references(() => groupOrders.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    joinedAt: ts("joined_at").notNull().defaultNow(),
  },
  (t) => [index("group_members_group_idx").on(t.groupId), check("group_members_role_chk", sql`${t.role} in (${literals(GROUP_ROLES)})`)],
);

/** Who added how many of a dish. For an open group, cart_items.qty of the host's cart is the sum of these rows per dish. */
export const groupContributions = pgTable(
  "group_contributions",
  {
    groupId: text("group_id")
      .notNull()
      .references(() => groupOrders.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    qty: integer("qty").notNull(),
    addedAt: ts("added_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.userId, t.dishId] }), check("group_contributions_qty_chk", sql`${t.qty} > 0`)],
);

export interface OrderLine {
  dishId: string;
  name: string;
  priceInr: number;
  qty: number;
  lineTotalInr: number;
  vegType: (typeof VEG_TYPES)[number];
  spiceLevel: number;
  allergens: Allergen[];
  prepMinutes: number;
}

export interface AddressSnapshot {
  label: string;
  addressLine?: string;
  city: (typeof CITIES)[number];
  lat: number;
  lng: number;
}

export interface ConfirmationSnapshot {
  restaurantId: string;
  restaurantName: string;
  items: OrderLine[];
  totalInr: number;
  eta: EtaBreakdown;
  address: AddressSnapshot;
}

export const confirmations = pgTable(
  "confirmations",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cartVersion: integer("cart_version").notNull(),
    itemsHash: text("items_hash").notNull(),
    /** Fingerprint of the delivery address, budget and safety profile at preview time. */
    contextHash: text("context_hash").notNull().default(""),
    snapshot: jsonb("snapshot").$type<ConfirmationSnapshot>().notNull(),
    totalInr: integer("total_inr").notNull(),
    reconfirmReasons: text("reconfirm_reasons").array().notNull().default(emptyTextArray),
    /** Set by the first place_order call on an order that needs a second explicit confirmation. */
    armedAt: ts("armed_at"),
    expiresAt: ts("expires_at").notNull(),
    usedAt: ts("used_at"),
    orderId: text("order_id"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("confirmations_user_created_idx").on(t.userId, t.createdAt),
    index("confirmations_expires_idx").on(t.expiresAt),
    check("confirmations_total_chk", sql`${t.totalInr} >= 0`),
  ],
);

export const orders = pgTable(
  "orders",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    restaurantName: text("restaurant_name").notNull(),
    items: jsonb("items").$type<OrderLine[]>().notNull(),
    totalInr: integer("total_inr").notNull(),
    address: jsonb("address").$type<AddressSnapshot>().notNull(),
    etaMinutes: integer("eta_minutes").notNull(),
    schedule: jsonb("schedule").$type<Schedule>().notNull(),
    confirmationId: text("confirmation_id").notNull().unique(),
    placedAt: ts("placed_at").notNull(),
    cancelledAt: ts("cancelled_at"),
    cancelReason: text("cancel_reason"),
    refundInr: integer("refund_inr"),
  },
  (t) => [
    index("orders_user_placed_idx").on(t.userId, t.placedAt),
    check("orders_total_chk", sql`${t.totalInr} >= 0`),
    check("orders_refund_chk", sql`${t.refundInr} is null or ${t.refundInr} >= 0`),
  ],
);

export const toolCalls = pgTable(
  "tool_calls",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    args: jsonb("args").$type<Record<string, unknown>>().notNull(),
    ok: boolean("ok").notNull(),
    errorCode: text("error_code"),
    ms: integer("ms").notNull(),
    client: text("client"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("tool_calls_user_idx").on(t.userId, t.createdAt), index("tool_calls_created_idx").on(t.createdAt)],
);

export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: ts("window_start").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] }), index("rate_limits_window_idx").on(t.windowStart)],
);
