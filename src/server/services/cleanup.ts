import { sql, type SQL } from "drizzle-orm";

import { getConfig } from "@/server/config";
import { getDb } from "@/server/db/client";

import { closeExpiredGroups } from "./groups";

const DAY_MS = 86_400_000;

/**
 * Data retention. Deletes in batches of CLEANUP_BATCH_SIZE rows (by ctid, which every table has)
 * so no statement holds locks for long, and stops at `deadline` so it fits one function run;
 * the next run continues. Deleting a test user cascades to its profile, cart, tokens and orders.
 */
export async function runCleanup(now: Date, deadline: number): Promise<Record<string, number>> {
  const db = await getDb();
  const { retention, rateLimits } = getConfig();
  const longestWindowMs = Math.max(...Object.values(rateLimits).map((r) => r.windowMs));
  const before = (days: number) => new Date(now.getTime() - days * DAY_MS);
  const jobs: Array<[table: string, where: SQL]> = [
    // Sliding-window limits read the previous window, so keep two windows.
    ["rate_limits", sql`window_start < ${new Date(now.getTime() - 2 * longestWindowMs)}`],
    ["sessions", sql`expires_at < ${now}`],
    ["api_tokens", sql`expires_at < ${now}`],
    ["confirmations", sql`expires_at < ${before(retention.confirmationsDays)}`],
    ["group_orders", sql`status <> 'open' and closed_at < ${before(retention.confirmationsDays)}`],
    ["tool_calls", sql`created_at < ${before(retention.toolCallsDays)}`],
    // A test user still in an open group stays until it closes: deleting them would drop their shares but not the
    // dishes they put in the host's cart.
    [
      "users",
      sql`is_eval and created_at < ${before(retention.evalUsersDays)} and not exists (
        select 1 from group_members m join group_orders g on g.id = m.group_id where m.user_id = users.id and g.status = 'open'
      )`,
    ],
  ];
  // Groups past their expiry hand the friends' dishes back before the old rows are deleted.
  const deleted: Record<string, number> = { groups_closed: await closeExpiredGroups(now, retention.batchSize) };
  for (const [table, where] of jobs) {
    deleted[table] = 0;
    const name = sql.identifier(table);
    for (;;) {
      // Both drivers (node-postgres and PGlite) return the deleted rows as `rows`.
      const { rows } = (await db.execute(
        sql`delete from ${name} where ctid in (select ctid from ${name} where ${where} limit ${retention.batchSize}) returning 1`,
      )) as { rows: unknown[] };
      deleted[table] += rows.length;
      if (rows.length < retention.batchSize || Date.now() > deadline) break;
    }
  }
  return deleted;
}
