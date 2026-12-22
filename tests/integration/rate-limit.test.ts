import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { getConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { rateLimits } from "@/server/db/schema";
import { runCleanup } from "@/server/services/cleanup";
import { hitRateLimit } from "@/server/services/telemetry";

import { setupDb } from "./helpers";

const rule = { limit: 10, windowMs: 60_000 };
const EDGE = 1_800_000_000_000 - (1_800_000_000_000 % rule.windowMs); // start of a window

beforeAll(async () => {
  await setupDb();
});

afterEach(() => {
  vi.useRealTimers();
});

const at = (ms: number) => vi.useFakeTimers({ now: ms, toFake: ["Date"] });

async function burst(key: string, n: number) {
  const results = [];
  for (let i = 0; i < n; i++) results.push(await hitRateLimit(key, rule));
  return results;
}

describe("sliding-window rate limit", () => {
  it("denies most of a burst right after a burst at the end of the previous window", async () => {
    at(EDGE + rule.windowMs - 1_000);
    expect((await burst("edge", 10)).every((r) => r.allowed)).toBe(true);
    at(EDGE + rule.windowMs + 1_000); // fixed window would allow all 10 again
    const second = await burst("edge", 10);
    expect(second.filter((r) => r.allowed).length).toBeLessThanOrEqual(1);
  });

  it("never denies steady traffic under the limit", async () => {
    for (let i = 0; i < 30; i++) {
      at(EDGE + 10 * rule.windowMs + i * 12_000); // 5 hits per window, spread evenly
      expect((await hitRateLimit("steady", rule)).allowed).toBe(true);
    }
  });

  it("gives a positive retryAfterSeconds, within the window, that is long enough", async () => {
    at(EDGE + 20 * rule.windowMs - 1_000);
    await burst("retry", 10);
    at(EDGE + 20 * rule.windowMs + 10_000);
    await hitRateLimit("retry", rule);
    const denied = await hitRateLimit("retry", rule); // 10 x 5/6 + 2 > 10
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(denied.retryAfterSeconds).toBeLessThanOrEqual(rule.windowMs / 1000);
    // After the wait the estimate (2 current hits, no new one) fits the limit again.
    const { windowMs, limit } = rule;
    const elapsed = 10_000 + denied.retryAfterSeconds * 1000;
    expect(10 * (1 - elapsed / windowMs) + 2).toBeLessThanOrEqual(limit);
    expect(10 * (1 - (elapsed - 1_000) / windowMs) + 2).toBeGreaterThan(limit);
  });

  it("counts concurrent hits exactly: only the limit is allowed", async () => {
    at(EDGE + 40 * rule.windowMs);
    const results = await Promise.all(Array.from({ length: 15 }, () => hitRateLimit("race", rule)));
    expect(results.filter((r) => r.allowed)).toHaveLength(rule.limit);
  });

  it("bounds retryAfterSeconds when the current window alone is over the limit", async () => {
    at(EDGE + 30 * rule.windowMs);
    const results = await burst("flood", 15);
    expect(results.at(-1)).toEqual({ allowed: false, retryAfterSeconds: 60 });
  });
});

describe("rate limit retention", () => {
  it("keeps the previous window of every rule and drops older ones", async () => {
    const longest = Math.max(...Object.values(getConfig().rateLimits).map((r) => r.windowMs));
    const now = Date.now();
    const current = Math.floor(now / longest) * longest;
    const db = await getDb();
    await db.insert(rateLimits).values([
      { key: "keep-prev", windowStart: new Date(current - longest), count: 1 },
      { key: "drop-old", windowStart: new Date(current - 3 * longest), count: 1 },
    ]);
    await runCleanup(new Date(now), Date.now() + 10_000);
    expect(await db.select().from(rateLimits).where(eq(rateLimits.key, "keep-prev"))).toHaveLength(1);
    expect(await db.select().from(rateLimits).where(eq(rateLimits.key, "drop-old"))).toHaveLength(0);
  });
});
