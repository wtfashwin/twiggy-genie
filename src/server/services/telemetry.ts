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
 * Fixed-window rate limit stored in Postgres, so it holds across serverless instances.
 * One upsert per call; expired windows are removed by the cleanup job, not on this path.
 */
export async function hitRateLimit(key: string, rule: RateLimit): Promise<RateLimitResult> {
  const db = await getDb();
  const now = Date.now();
  const windowStart = new Date(Math.floor(now / rule.windowMs) * rule.windowMs);
  const [row] = await db
    .insert(rateLimits)
    .values({ key, windowStart, count: 1 })
    .onConflictDoUpdate({ target: [rateLimits.key, rateLimits.windowStart], set: { count: sql`${rateLimits.count} + 1` } })
    .returning({ count: rateLimits.count });
  const retryAfterSeconds = Math.ceil((windowStart.getTime() + rule.windowMs - now) / 1000);
  return { allowed: (row?.count ?? 0) <= rule.limit, retryAfterSeconds };
}

/** Counter rows for a global budget. More shards spread writes; each shard allows its share. */
const GLOBAL_SHARDS = 8;

/**
 * A budget shared by all users (for example total LLM calls per hour). A single counter row
 * would serialise every request on one row lock, so the budget is split across shards and
 * each request counts against a random one. The cap holds to within one shard's share.
 */
export async function hitGlobalRateLimit(key: string, rule: RateLimit): Promise<RateLimitResult> {
  const shard = Math.floor(Math.random() * GLOBAL_SHARDS);
  return hitRateLimit(`${key}:${shard}`, { limit: Math.max(1, Math.ceil(rule.limit / GLOBAL_SHARDS)), windowMs: rule.windowMs });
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
      args: entry.args,
      ok: entry.ok,
      errorCode: entry.errorCode ?? null,
      ms: Math.round(entry.ms),
      client: entry.client ?? null,
    });
  });
}
