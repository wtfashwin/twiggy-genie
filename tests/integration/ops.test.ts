import { eq, like } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { resetConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { rateLimits, users } from "@/server/db/schema";
import { verifyApiToken } from "@/server/services/tokens";

import { mintToken, setupDb } from "./helpers";

beforeAll(async () => {
  await setupDb();
});

afterEach(() => {
  delete process.env.CRON_SECRET;
  delete process.env.CLEANUP_BATCH_SIZE;
  resetConfig();
});

describe("retention cleanup", () => {
  it("needs the cron secret, deletes only expired rows in batches, and cascades old test users", async () => {
    const { GET } = await import("@/app/api/cron/cleanup/route");
    const call = (authorization?: string) => GET(new Request("http://twiggy.test/api/cron/cleanup", { headers: authorization ? { authorization } : {} }));
    expect((await call("Bearer anything-at-all-here")).status).toBe(401); // no secret configured

    process.env.CRON_SECRET = "c".repeat(32);
    process.env.CLEANUP_BATCH_SIZE = "100";
    resetConfig();
    const db = await getDb();
    const old = new Date(Date.now() - 30 * 86_400_000);
    await db.insert(rateLimits).values([
      ...Array.from({ length: 250 }, (_, i) => ({ key: `cleanup-test:${i}`, windowStart: old, count: 1 })),
      { key: "cleanup-test:fresh", windowStart: new Date(), count: 1 },
    ]);
    const { userId: oldUser } = (await verifyApiToken(await mintToken({ diet: "veg", city: "Pune" })))!;
    const { userId: newUser } = (await verifyApiToken(await mintToken({ diet: "veg", city: "Pune" })))!;
    await db.update(users).set({ createdAt: old }).where(eq(users.id, oldUser));

    expect((await call(`Bearer ${"x".repeat(32)}`)).status).toBe(401);
    const res = await call(`Bearer ${"c".repeat(32)}`);
    expect(res.status).toBe(200);
    const { deleted } = (await res.json()) as { deleted: Record<string, number> };
    expect(deleted.rate_limits).toBeGreaterThanOrEqual(250);
    expect(deleted.users).toBeGreaterThanOrEqual(1);

    const left = await db.select({ key: rateLimits.key }).from(rateLimits).where(like(rateLimits.key, "cleanup-test:%"));
    expect(left).toEqual([{ key: "cleanup-test:fresh" }]);
    expect(await db.select().from(users).where(eq(users.id, oldUser))).toEqual([]);
    expect(await db.select({ id: users.id }).from(users).where(eq(users.id, newUser))).toHaveLength(1);
  });
});
