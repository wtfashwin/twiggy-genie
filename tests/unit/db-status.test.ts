import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import { loadDataset } from "@/server/dataset";
import { openPglite } from "@/server/db/client";
import { migrateDb } from "@/server/db/migrate";
import { seedCatalogue } from "@/server/db/seed";
import { differences, snapshotDb } from "@/server/db/status";

async function seeded() {
  const db = await openPglite();
  await migrateDb(db);
  await seedCatalogue(db, await loadDataset());
  return db;
}

// Each test migrates and seeds one or two full databases; a busy machine needs more than the 30 s default.
const SLOW = 120_000;

describe("db:status", () => {
  it("reports two identically seeded databases as in sync", async () => {
    const [a, b] = [await snapshotDb(await seeded()), await snapshotDb(await seeded())];
    expect(a.restaurants).toBe(120);
    expect(a.dishes).toBe(3000);
    expect(a.migrations).toBeGreaterThan(0);
    expect(differences(a, b)).toEqual([]);
  }, SLOW);

  it("reports a changed dish price, and a missing dish, as different", async () => {
    const a = await seeded();
    const b = await seeded();
    await b.execute(sql`update dishes set price_inr = price_inr + 1 where id = (select min(id) from dishes)`);
    expect(differences(await snapshotDb(a), await snapshotDb(b))).toEqual(["catalogue content"]);
    await b.execute(sql`delete from dishes where id = (select max(id) from dishes)`);
    expect(differences(await snapshotDb(a), await snapshotDb(b))).toEqual(["row counts", "catalogue content"]);
  }, SLOW);

  it("reads everything in one statement so the numbers come from one moment", async () => {
    const db = await seeded();
    const spy = vi.spyOn(db, "execute");
    await snapshotDb(db);
    expect(spy).toHaveBeenCalledTimes(1);
  }, SLOW);
});
