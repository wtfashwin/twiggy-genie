import { sql } from "drizzle-orm";

import { getConfig, type RateLimit } from "@/server/config";
import { runAfterResponse } from "@/server/background";
import { getDb } from "@/server/db/client";
import { rateLimits, toolCalls } from "@/server/db/schema";

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Sliding-window rate limit stored in Postgres, so it holds across serverless instances.
 * The estimate weighs the previous window by how much of it still overlaps the last windowMs:
 * previous x (1 - elapsed/windowMs) + current. This stops a burst on each side of a window edge
 * from getting 2x the limit. One statement per call (upsert the current window, read the previous);
 * denied hits still count. Expired windows are removed by the cleanup job, not on this path.
 */
export async function hitRateLimit(key: string, rule: RateLimit): Promise<RateLimitResult> {
  const db = await getDb();
  const now = Date.now();
  const { windowMs, limit } = rule;
  const start = Math.floor(now / windowMs) * windowMs;
  const elapsed = now - start;
  const { rows } = (await db.execute(sql`
    with hit as (
      insert into ${rateLimits} (key, window_start, count) values (${key}, ${new Date(start)}, 1)
      on conflict (key, window_start) do update set count = ${rateLimits.count} + 1
      returning count
    )
    select hit.count as current,
      coalesce((select count from ${rateLimits} where key = ${key} and window_start = ${new Date(start - windowMs)}), 0) as previous
    from hit
  `)) as { rows: Array<{ current: number; previous: number }> };
  return verdict(Number(rows[0]?.current ?? 0), Number(rows[0]?.previous ?? 0), rule, elapsed);
}

/** Whether a key is already over its limit, without counting this look: a read only. */
export async function peekRateLimit(key: string, rule: RateLimit): Promise<RateLimitResult> {
  const db = await getDb();
  const now = Date.now();
  const start = Math.floor(now / rule.windowMs) * rule.windowMs;
  const { rows } = (await db.execute(sql`
    select
      coalesce(sum(count) filter (where window_start = ${new Date(start)}), 0) as current,
      coalesce(sum(count) filter (where window_start = ${new Date(start - rule.windowMs)}), 0) as previous
    from ${rateLimits}
    where key = ${key} and window_start >= ${new Date(start - rule.windowMs)}
  `)) as { rows: Array<{ current: number; previous: number }> };
  return verdict(Number(rows[0]?.current ?? 0), Number(rows[0]?.previous ?? 0), rule, now - start);
}

function verdict(current: number, previous: number, { windowMs, limit }: RateLimit, elapsed: number): RateLimitResult {
  const allowed = previous * (1 - elapsed / windowMs) + current <= limit;
  // Solving previous x (1 - (elapsed + t)/windowMs) + current <= limit for t gives the wait below;
  // with no previous hits, or a current count over the limit, only the window's end helps.
  const toEnd = windowMs - elapsed;
  const needed = previous > 0 ? windowMs * (1 - (limit - current) / previous) - elapsed : toEnd;
  const retryAfterSeconds = Math.min(windowMs / 1000, Math.max(1, Math.ceil(Math.min(needed, toEnd) / 1000)));
  return { allowed, retryAfterSeconds };
}

/** A join link is a secret while the group is open, so the log keeps only the first characters of the code. */
function redacted(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  return tool === "join_group_order" && typeof args.code === "string" ? { ...args, code: `${args.code.slice(0, 4)}…` } : args;
}

/**
 * Records one MCP tool call for audits and debugging, after the response is sent.
 * TOOL_LOG_SAMPLE_RATE below 1 keeps a share of calls at high volume. Never throws.
 */
export function logToolCall(entry: {
  userId: string;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  errorCode?: string;
  ms: number;
  client?: string;
}): void {
  const rate = getConfig().telemetry.toolLogSampleRate;
  if (rate < 1 && Math.random() >= rate) return;
  runAfterResponse("tool_call log", async () => {
    const db = await getDb();
    await db.insert(toolCalls).values({
      userId: entry.userId,
      tool: entry.tool,
      args: redacted(entry.tool, entry.args),
      ok: entry.ok,
      errorCode: entry.errorCode ?? null,
      ms: Math.round(entry.ms),
      client: entry.client ?? null,
    });
  });
}
