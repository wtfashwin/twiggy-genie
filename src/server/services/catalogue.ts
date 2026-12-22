import { buildCatalogue, type Catalogue } from "@/core/catalogue";
import { safeName } from "@/core/sanitize";
import { getDb } from "@/server/db/client";
import { dishes, restaurants } from "@/server/db/schema";

declare global {
  var __twiggyCatalogue: Promise<Catalogue> | undefined;
}

/**
 * The catalogue is small (120 restaurants, 3,000 dishes), read-only, and cached per process.
 * Await it before opening a transaction: its first load runs on another connection, and inside a
 * transaction on PGlite (one connection) that load would wait forever.
 */
export function getCatalogue(): Promise<Catalogue> {
  globalThis.__twiggyCatalogue ??= loadCatalogue().catch((error: unknown) => {
    globalThis.__twiggyCatalogue = undefined;
    throw error;
  });
  return globalThis.__twiggyCatalogue;
}

/** A suspicious name becomes a neutral label; the original is logged once, here, at load. */
function cleanName(name: string, fallback: string): string {
  const safe = safeName(name, fallback);
  if (safe === fallback) console.warn(`catalogue: replaced suspicious name ${JSON.stringify(name.slice(0, 80))} with "${fallback}"`);
  return safe;
}

async function loadCatalogue(): Promise<Catalogue> {
  const db = await getDb();
  const [restaurantRows, dishRows] = await Promise.all([db.select().from(restaurants), db.select().from(dishes)]);
  if (restaurantRows.length === 0) throw new Error("Catalogue is empty. Run `pnpm db:setup` first.");
  return buildCatalogue(
    restaurantRows.map((r) => ({
      id: r.id,
      name: cleanName(r.name, `Restaurant ${r.id}`),
      city: r.city,
      cuisine: r.cuisine,
      description: r.descriptionClean,
      injectionFlags: r.injectionFlags,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.openHours,
      isOpen: r.isOpen,
      priceBand: r.priceBand,
    })),
    dishRows.map((d) => {
      const name = cleanName(d.name, `Dish ${d.id}`);
      return name === d.name ? d : { ...d, name, baseName: name };
    }),
  );
}
