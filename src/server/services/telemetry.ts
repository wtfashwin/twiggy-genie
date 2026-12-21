import { lt, sql } from "drizzle-orm";

import { getDb } from "@/server/db/client";
import { rateLimits, toolCalls } from "@/server/db/schema";

/** Fixed-window rate limit stored in Postgres, so it holds across serverless instances. */
export async function hitRateLimit(key: string, limit: number, windowMs: number): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const db = await getDb();
  const now = Date.now();
  const windowStart = new Date(Math.floor(now / windowMs) * windowMs);
  const [row] = await db
    .insert(rateLimits)
    .values({ key, windowStart, count: 1 })
    .onConflictDoUpdate({ target: [rateLimits.key, rateLimits.windowStart], set: { count: sql`${rateLimits.count} + 1` } })
    .returning({ count: rateLimits.count });
  if (Math.random() < 0.01) {
    await db.delete(rateLimits).where(lt(rateLimits.windowStart, new Date(now - 24 * 60 * 60 * 1000)));
  }
  const retryAfterSeconds = Math.ceil((windowStart.getTime() + windowMs - now) / 1000);
  return { allowed: (row?.count ?? 0) <= limit, retryAfterSeconds };
}

/** Records one MCP tool call for the trace UI and eval metrics. Never throws: logging must not break a tool. */
export async function logToolCall(entry: {
  userId: string;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  errorCode?: string;
  ms: number;
  client?: string;
}): Promise<void> {
  try {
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
  } catch (error) {
    console.error("tool_call log failed", error);
  }
}
