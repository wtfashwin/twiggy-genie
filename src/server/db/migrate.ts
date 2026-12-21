import { sql } from "drizzle-orm";

import { getConfig } from "../config";
import { driverOf, MIGRATIONS_FOLDER, type Db } from "./client";

/**
 * Applies pending SQL migrations with the migrator that matches the driver behind `db`.
 *
 * On Postgres it then sets the database's statement timeout (DATABASE_STATEMENT_TIMEOUT_MS, 0 is off) for every
 * new connection, so a stuck query or lock wait cannot hold a request until the platform's limit. Set on the
 * database rather than per connection, it applies through any connection pooler and costs no round trip. The role
 * running this must own the database (Neon's default role does). A migration that needs longer can start with
 * `SET LOCAL statement_timeout = 0`. PGlite is one in-process connection and is left as is.
 */
export async function migrateDb(db: Db): Promise<void> {
  if (driverOf(db) === "pglite") {
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    await migrate(db as never, { migrationsFolder: MIGRATIONS_FOLDER });
    return;
  }
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");
  await migrate(db as never, { migrationsFolder: MIGRATIONS_FOLDER });
  // ALTER DATABASE takes no bind parameters; the value is an integer validated by the config schema.
  const ms = getConfig().database.statementTimeoutMs;
  await db.execute(sql.raw(`do $$ begin execute format('alter database %I set statement_timeout = %s', current_database(), ${ms}); end $$`));
}
