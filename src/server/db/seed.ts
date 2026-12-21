import { count, getTableColumns, sql, type SQL } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";

import { baseDishName } from "@/core/dataset";
import { sanitizeText } from "@/core/sanitize";
import { loadDataset, type Dataset } from "@/server/dataset";

import type { Db } from "./client";
import { dishes, restaurants } from "./schema";

const EXPECTED = { restaurants: 120, dishes: 3000 } as const;

/** `SET col = excluded.col` for every non-key column, so re-seeding updates rows in place. */
function excludedSet<T extends PgTable>(table: T, key: string): Record<string, SQL> {
  return Object.fromEntries(
    Object.entries(getTableColumns(table))
      .filter(([name]) => name !== key)
      .map(([name, column]) => [name, sql.raw(`excluded."${column.name}"`)]),
  );
}

function chunks<T>(rows: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

export interface SeedReport {
  restaurants: number;
  dishes: number;
  closed: string[];
  sanitized: { id: string; flags: string[]; removed: string[] }[];
}

/** Upserts the dataset's restaurants and dishes. Safe to run any number of times. */
export async function seedCatalogue(db: Db, ds: Dataset): Promise<SeedReport> {
  const sanitized: SeedReport["sanitized"] = [];
  const restaurantRows = ds.restaurants.map((r) => {
    const s = sanitizeText(r.description);
    if (s.flags.length > 0) sanitized.push({ id: r.id, flags: s.flags, removed: s.removed });
    return {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      descriptionRaw: r.description,
      descriptionClean: s.clean,
      injectionFlags: s.flags,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
    };
  });
  const dishRows = ds.dishes.map((d) => ({
    id: d.id,
    restaurantId: d.restaurant_id,
    name: d.name,
    baseName: baseDishName(d.name),
    vegType: d.veg_type,
    jainFriendly: d.jain_friendly,
    spiceLevel: d.spice_level,
    allergens: d.allergens,
    priceInr: d.price,
    prepMinutes: d.prep_minutes,
    rating: d.rating,
  }));

  await db.transaction(async (tx) => {
    for (const rows of chunks(restaurantRows, 200)) {
      await tx.insert(restaurants).values(rows).onConflictDoUpdate({ target: restaurants.id, set: excludedSet(restaurants, "id") });
    }
    for (const rows of chunks(dishRows, 500)) {
      await tx.insert(dishes).values(rows).onConflictDoUpdate({ target: dishes.id, set: excludedSet(dishes, "id") });
    }
  });

  return {
    restaurants: restaurantRows.length,
    dishes: dishRows.length,
    closed: ds.restaurants.filter((r) => !r.is_open).map((r) => r.id),
    sanitized,
  };
}

/** Seeds the catalogue only when it is missing or incomplete. Used by the zero-setup local database. */
export async function ensureCatalogue(db: Db): Promise<void> {
  const [r] = await db.select({ n: count() }).from(restaurants);
  const [d] = await db.select({ n: count() }).from(dishes);
  if (r?.n === EXPECTED.restaurants && d?.n === EXPECTED.dishes) return;
  await seedCatalogue(db, await loadDataset());
}
