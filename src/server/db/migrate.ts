import { driverOf, MIGRATIONS_FOLDER, type Db } from "./client";

/** Applies pending SQL migrations with the migrator that matches the driver behind `db`. */
export async function migrateDb(db: Db): Promise<void> {
  if (driverOf(db) === "pglite") {
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    await migrate(db as never, { migrationsFolder: MIGRATIONS_FOLDER });
  } else {
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    await migrate(db as never, { migrationsFolder: MIGRATIONS_FOLDER });
  }
}
