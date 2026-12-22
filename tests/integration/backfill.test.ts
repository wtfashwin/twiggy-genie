import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { cellOf } from "@/core/pods";
import type { Db } from "@/server/db/client";
import { backfillH3Cells } from "@/server/db/backfill";

import { setupDb } from "./helpers";

let db: Db;
beforeAll(async () => {
  db = await setupDb();
});

const rows = async (query: string) => ((await db.execute(sql.raw(query))) as unknown as { rows: Record<string, unknown>[] }).rows;

describe("H3 backfill", () => {
  it("fills every legacy profile in batches, leaves filled ones alone, and does nothing when run again", async () => {
    // 1,201 legacy rows: three batches of 500, the last one short.
    await db.execute(sql`insert into users (id) select 'legacy' || g from generate_series(1, 1201) g`);
    await db.execute(sql`insert into profiles (user_id, diet, city, address_label, lat, lng)
      select 'legacy' || g, 'veg', 'Bengaluru', 'x', 12.9 + (g % 100) / 1000.0, 77.5 + (g % 50) / 1000.0 from generate_series(1, 1201) g`);
    await db.execute(sql`insert into users (id) values ('filled')`);
    await db.execute(sql`insert into profiles (user_id, diet, city, address_label, lat, lng, h3_cell) values ('filled', 'veg', 'Pune', 'x', 18.5, 73.8, '8860145b49fffff')`);

    expect(await backfillH3Cells(db, 8)).toBe(1201);

    expect(await rows(`select count(*)::int as n from profiles where h3_cell is null`)).toEqual([{ n: 0 }]);
    const sample = (await rows(`select lat, lng, h3_cell from profiles where user_id = 'legacy7'`))[0]!;
    expect(sample.h3_cell).toBe(cellOf(sample.lat as number, sample.lng as number, 8));
    expect(await rows(`select h3_cell from profiles where user_id = 'filled'`)).toEqual([{ h3_cell: "8860145b49fffff" }]);
    expect(await backfillH3Cells(db, 8)).toBe(0);
  });
});
