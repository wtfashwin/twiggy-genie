import { sql } from "drizzle-orm";

import { cellOf } from "../../core/pods";
import type { Db } from "./client";

const BATCH = 500;

/**
 * Fills `h3_cell` for profiles saved before migration 0003. Idempotent: only rows still null are touched, so a
 * rerun after a crash continues where it stopped. O(N) rows in ceil(N / 500) round trips of one read and one
 * update each, so no statement holds locks for long. Reads never wait for this: the pod is computed from lat/lng.
 */
export async function backfillH3Cells(db: Db, cellRes: number): Promise<number> {
  let done = 0;
  for (;;) {
    const { rows } = (await db.execute(sql`select user_id, lat, lng from profiles where h3_cell is null limit ${BATCH}`)) as unknown as {
      rows: { user_id: string; lat: number; lng: number }[];
    };
    if (rows.length === 0) return done;
    const values = sql.join(rows.map((r) => sql`(${r.user_id}, ${cellOf(r.lat, r.lng, cellRes)})`), sql`, `);
    await db.execute(sql`update profiles p set h3_cell = v.cell from (values ${values}) as v(id, cell) where p.user_id = v.id and p.h3_cell is null`);
    done += rows.length;
  }
}
