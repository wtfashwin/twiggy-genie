import path from "node:path";

import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";

import * as schema from "./schema";

/** Any Drizzle Postgres database: node-postgres (Neon) in production, PGlite locally and in tests. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export const MIGRATIONS_FOLDER = path.join(process.cwd(), "src/server/db/migrations");

declare global {
  var __twiggyDb: Promise<Db> | undefined;
}

export type Driver = "pg" | "pglite";
const drivers = new WeakMap<object, Driver>();

export function driverOf(db: Db): Driver {
  const driver = drivers.get(db);
  if (!driver) throw new Error("Database was not created by src/server/db/client.ts");
  return driver;
}

/**
 * DATABASE_URL decides the driver:
 * - postgres:// or postgresql:// → node-postgres pool (Neon in production).
 * - pglite://<dir> or unset (development only) → embedded PGlite at <dir> (default .data/pglite),
 *   migrated and seeded automatically on first use, so `pnpm dev` works with no database server.
 */
export function getDb(): Promise<Db> {
  globalThis.__twiggyDb ??= createDb(process.env.DATABASE_URL).catch((error: unknown) => {
    globalThis.__twiggyDb = undefined;
    throw error;
  });
  return globalThis.__twiggyDb;
}

/** Tests inject their own in-memory database. */
export function setDb(db: Db): void {
  globalThis.__twiggyDb = Promise.resolve(db);
}

async function createDb(url: string | undefined): Promise<Db> {
  if (url && /^postgres(ql)?:\/\//.test(url)) return openPostgres(url);
  if (url && !url.startsWith("pglite://")) throw new Error("DATABASE_URL must start with postgres://, postgresql:// or pglite://");
  if (!url && process.env.NODE_ENV === "production") throw new Error("DATABASE_URL is not set");
  const dir = url ? url.slice("pglite://".length) : ".data/pglite";
  const db = await openPglite(dir === "memory" ? undefined : path.resolve(dir));
  const { migrateDb } = await import("./migrate");
  await migrateDb(db);
  const { ensureCatalogue } = await import("./seed");
  await ensureCatalogue(db);
  return db;
}

/** Opens a node-postgres pool: the production driver. */
export async function openPostgres(url: string): Promise<Db> {
  const { Pool } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { getConfig } = await import("../config");
  const { poolMax, idleTimeoutMs, connectTimeoutMs } = getConfig().database;
  // Small per-instance pool: serverless instances multiply it, so point DATABASE_URL at Neon's pooler.
  const pool = new Pool({ connectionString: url, max: poolMax, idleTimeoutMillis: idleTimeoutMs, connectionTimeoutMillis: connectTimeoutMs });
  // An idle client can lose its connection (Neon suspends idle computes, networks drop). The pool then discards it
  // and emits "error"; without a listener Node treats that event as unhandled and the server process exits.
  pool.on("error", (error) => console.error("database: idle connection lost:", error.message));
  const db = drizzle({ client: pool, schema }) as unknown as Db;
  drivers.set(db, "pg");
  return db;
}

/** Opens an embedded PGlite database. `dataDir` undefined means in-memory. */
export async function openPglite(dataDir?: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = dataDir ? new PGlite(dataDir) : new PGlite();
  const db = drizzle({ client, schema }) as unknown as Db;
  drivers.set(db, "pglite");
  return db;
}

/** A transaction handle; services accept either a database or a transaction. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Executor = Db | Tx;
