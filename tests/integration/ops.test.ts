import { eq, like, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { getConfig, resetConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { rateLimits, users } from "@/server/db/schema";
import { verifyApiToken } from "@/server/services/tokens";
import { migrateDb } from "@/server/db/migrate";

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

describe.skipIf(!process.env.TEST_DATABASE_URL)("database pool on Postgres", () => {
  // Neon suspends idle computes and networks drop connections. An idle pooled client then emits
  // "error"; with no listener, Node treats that as unhandled and the whole server process exits.
  it("survives the database closing an idle connection", async () => {
    const { Client } = await import("pg");
    const db = await getDb();
    const pool = (db as unknown as { $client: { totalCount: number } }).$client;
    const { rows } = (await db.execute(sql`select pg_backend_pid() as pid`)) as unknown as { rows: { pid: number }[] };
    const before = pool.totalCount;
    // The pool's idle reaper also drops clients, without an error; it must not fire within this test's wait.
    const waitMs = 5_000;
    expect(getConfig().database.idleTimeoutMs).toBeGreaterThan(waitMs);
    const admin = new Client({ connectionString: process.env.TEST_DATABASE_URL });
    await admin.connect();
    await admin.query("select pg_terminate_backend($1)", [rows[0]!.pid]);
    await admin.end();
    // The pool drops the dead client and emits "error" in the same step. The test adds no listener of its own,
    // so without the app's listener that event is unhandled and the run fails.
    const stop = Date.now() + waitMs;
    while (pool.totalCount >= before && Date.now() < stop) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(pool.totalCount).toBeLessThan(before);
    const after = (await db.execute(sql`select 1 as ok`)) as unknown as { rows: { ok: number }[] };
    expect(after.rows).toEqual([{ ok: 1 }]);
  });

  it("gives every new connection the configured statement timeout, and re-applies a changed one", async () => {
    const { Client } = await import("pg");
    const db = await getDb();
    const { connectionString } = (db as unknown as { $client: { options: { connectionString: string } } }).$client.options;
    const timeoutOfNewConnection = async () => {
      const session = new Client({ connectionString });
      await session.connect();
      try {
        const { rows } = await session.query<{ setting: string }>("select setting from pg_settings where name = 'statement_timeout'");
        return Number(rows[0]!.setting);
      } finally {
        await session.end();
      }
    };
    const configured = getConfig().database.statementTimeoutMs;
    expect(await timeoutOfNewConnection()).toBe(configured);
    // The changed value is the largest allowed, so a pooled connection opened meanwhile never gets a tight limit.
    const previous = process.env.DATABASE_STATEMENT_TIMEOUT_MS;
    process.env.DATABASE_STATEMENT_TIMEOUT_MS = "600000";
    resetConfig();
    try {
      await migrateDb(db);
      expect(await timeoutOfNewConnection()).toBe(600_000);
    } finally {
      if (previous === undefined) delete process.env.DATABASE_STATEMENT_TIMEOUT_MS;
      else process.env.DATABASE_STATEMENT_TIMEOUT_MS = previous;
      resetConfig();
      await migrateDb(db);
    }
    expect(await timeoutOfNewConnection()).toBe(configured);
  });

  it("warns and carries on when the role may not set the statement timeout, so setup still seeds", async () => {
    const db = await getDb();
    // The migrator runs its SQL through the session, so this one rejection reaches only the timeout statement.
    const execute = vi.spyOn(db, "execute").mockRejectedValueOnce(new Error("must be owner of database"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await expect(migrateDb(db)).resolves.toBeUndefined();
      expect(execute).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("NOT set (must be owner of database)"));
    } finally {
      execute.mockRestore();
      warn.mockRestore();
    }
  });
});
