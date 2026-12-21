import { sql } from "drizzle-orm";

import { getConfig } from "../config";
import { driverOf, MIGRATIONS_FOLDER, type Db } from "./client";

/**
 * Applies pending SQL migrations with the migrator that matches the driver behind `db`.
 *
 * On Postgres it then sets the database's statement timeout (DATABASE_STATEMENT_TIMEOUT_MS), so a stuck query or
 * lock wait cannot hold a request until the platform's limit. Set on the database rather than per connection, it
 * costs no round trip and works through any pooler, for connections opened after it runs; a pooler's existing
 * server connections pick it up as they are replaced. Only the database owner may set it (on Neon, normally the
 * role created with the database); otherwise this warns and the app runs without the limit. A migration that
 * needs longer can start with `SET LOCAL statement_timeout = 0`. PGlite is one in-process connection: left as is.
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
  try {
    await db.execute(sql.raw(`do $$ begin execute format('alter database %I set statement_timeout = %s', current_database(), ${ms}); end $$`));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`database: statement timeout of ${ms} ms NOT set (${reason}). Run pnpm db:setup as the database owner.`);
  }
}
