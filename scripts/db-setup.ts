/**
 * Migrates the database named by DATABASE_URL, seeds the catalogue and fills the H3 cell of older profiles, then
 * prints a data-quality report. Safe to re-run.
 *
 *   pnpm db:setup                      # uses DATABASE_URL from .env.local, else .data/pglite
 *   DATABASE_URL=postgres://… pnpm db:setup
 *
 * Stop `pnpm dev` first when targeting the local PGlite directory: PGlite allows one process at a time.
 */
import { existsSync } from "node:fs";

import { getConfig } from "@/server/config";
import { backfillH3Cells } from "@/server/db/backfill";
import { getDb } from "@/server/db/client";
import { migrateDb } from "@/server/db/migrate";
import { seedCatalogue } from "@/server/db/seed";
import { loadDataset } from "@/server/dataset";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const db = await getDb();
await migrateDb(db);
const ds = await loadDataset();
const report = await seedCatalogue(db, ds);

const backfilled = await backfillH3Cells(db, getConfig().location.cellRes);

const target = (process.env.DATABASE_URL ?? "pglite://.data/pglite").replace(/\/\/[^@/]*@/, "//***@");
console.log(`Seeded ${report.restaurants} restaurants and ${report.dishes} dishes into ${target}`);
console.log(`H3 cells filled for ${backfilled} existing profiles`);
console.log(`Closed restaurants (${report.closed.length}): ${report.closed.join(", ")}`);
console.log(`Descriptions sanitized (${report.sanitized.length}):`);
for (const s of report.sanitized) {
  console.log(`  ${s.id}  flags=[${s.flags.join(", ")}]  removed=${JSON.stringify(s.removed[0]?.slice(0, 70) ?? "")}`);
}
const byCity = new Map<string, number>();
for (const r of ds.restaurants) byCity.set(r.city, (byCity.get(r.city) ?? 0) + 1);
console.log(`Restaurants per city: ${[...byCity].map(([c, n]) => `${c} ${n}`).join(", ")}`);
const prices = ds.dishes.map((d) => d.price);
console.log(`Dish price range: ₹${Math.min(...prices)}–₹${Math.max(...prices)}`);
process.exit(0);
