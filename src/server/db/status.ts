import { sql } from "drizzle-orm";

import type { Db } from "./client";

/** What one database holds, in a form that two databases can be compared by. */
export interface DbSnapshot {
  version: string;
  migrations: number;
  /** Hash of the newest applied migration, shortened. Same migration files give the same hash. */
  lastMigration: string | null;
  restaurants: number;
  dishes: number;
  /** md5 over every catalogue row, in id order. */
  catalogue: string;
}

/**
 * Reads a snapshot in one query and transfers a few bytes: the hash is computed inside Postgres.
 * `t::text` renders a whole row, so a change to any seeded column changes the fingerprint. Read-only.
 */
export async function snapshotDb(db: Db): Promise<DbSnapshot> {
  // One statement, so counts, migrations and fingerprint all come from the same moment.
  const res = await db.execute(sql`
    select current_setting('server_version') as version,
           (select count(*) from drizzle.__drizzle_migrations) as migrations,
           (select left(hash, 12) from drizzle.__drizzle_migrations order by created_at desc limit 1) as last,
           (select count(*) from restaurants) as restaurants,
           (select count(*) from dishes) as dishes,
           md5(coalesce((select string_agg(r::text, E'\n' order by r.id) from restaurants r), '') || '#' ||
               coalesce((select string_agg(d::text, E'\n' order by d.id) from dishes d), '')) as fingerprint`);
  const a = rows<{
    version: string; migrations: string; last: string | null; restaurants: string; dishes: string; fingerprint: string;
  }>(res)[0]!;
  return {
    version: a.version,
    migrations: Number(a.migrations),
    lastMigration: a.last,
    restaurants: Number(a.restaurants),
    dishes: Number(a.dishes),
    catalogue: a.fingerprint,
  };
}

// node-postgres and PGlite both return { rows }; a bare array is accepted too.
function rows<T>(result: unknown): T[] {
  return Array.isArray(result) ? (result as T[]) : ((result as { rows: T[] }).rows);
}

/** Names of the parts that differ. Empty means in sync. The server version is not compared: Neon and Docker may differ. */
export function differences(a: DbSnapshot, b: DbSnapshot): string[] {
  const out: string[] = [];
  if (a.migrations !== b.migrations || a.lastMigration !== b.lastMigration) out.push("migrations");
  if (a.restaurants !== b.restaurants || a.dishes !== b.dishes) out.push("row counts");
  if (a.catalogue !== b.catalogue) out.push("catalogue content");
  return out;
}

export function describe(label: string, s: DbSnapshot): string {
  return [
    `${label}`,
    `  server       PostgreSQL ${s.version}`,
    `  migrations   ${s.migrations} applied, last ${s.lastMigration ?? "none"}`,
    `  catalogue    ${s.restaurants} restaurants, ${s.dishes} dishes`,
    `  fingerprint  ${s.catalogue}`,
  ].join("\n");
}
