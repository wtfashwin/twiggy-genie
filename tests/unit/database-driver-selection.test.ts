import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getConfig, resetConfig } from "@/server/config";
import { driverOf, getDb, openPostgres, type Db } from "@/server/db/client";
import { restaurants } from "@/server/db/schema";
// Loaded now, while the working directory is still the project's: the dataset cache path is fixed at load time.
import "@/server/dataset";

// A server address nothing listens on. A pool connects only when it is first used, so no network is touched.
const NOWHERE = "postgres://user:secret@127.0.0.1:1/twiggy";
const SLOW = 120_000;

afterEach(async () => {
  const open = globalThis.__twiggyDb;
  globalThis.__twiggyDb = undefined;
  if (open) {
    const db = (await open.catch(() => undefined)) as (Db & { $client?: { end?: () => Promise<void>; close?: () => Promise<void> } }) | undefined;
    await db?.$client?.end?.().catch(() => undefined);
    await db?.$client?.close?.().catch(() => undefined);
  }
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetConfig();
});

describe("which database DATABASE_URL selects", () => {
  it("opens a node-postgres pool sized from the settings for a postgres address, without connecting", async () => {
    vi.stubEnv("DATABASE_URL", NOWHERE);
    const db = await getDb();
    expect(driverOf(db)).toBe("pg");
    const { options } = (db as unknown as { $client: { options: { max: number; idleTimeoutMillis: number; connectionTimeoutMillis: number; connectionString: string } } }).$client;
    const { poolMax, idleTimeoutMs, connectTimeoutMs } = getConfig().database;
    expect(options).toMatchObject({ max: poolMax, idleTimeoutMillis: idleTimeoutMs, connectionTimeoutMillis: connectTimeoutMs, connectionString: NOWHERE });
  });

  it("accepts the postgresql scheme too", async () => {
    vi.stubEnv("DATABASE_URL", NOWHERE.replace("postgres://", "postgresql://"));
    expect(driverOf(await getDb())).toBe("pg");
  });

  it("hands out the same database to every caller", async () => {
    vi.stubEnv("DATABASE_URL", NOWHERE);
    expect(await getDb()).toBe(await getDb());
  });

  it("logs a lost idle connection instead of letting the process die", async () => {
    const db = await openPostgres(NOWHERE);
    const pool = (db as unknown as { $client: { emit: (event: string, error: Error) => boolean; end: () => Promise<void> } }).$client;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => pool.emit("error", new Error("connection reset by peer"))).not.toThrow();
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]!.join(" "))).toContain("connection reset by peer");
    await pool.end();
  });

  it("refuses an address that is neither postgres nor pglite, and tries again on the next call", async () => {
    vi.stubEnv("DATABASE_URL", "mysql://localhost/twiggy");
    await expect(getDb()).rejects.toThrow("DATABASE_URL");
    expect(globalThis.__twiggyDb).toBeUndefined();
    vi.stubEnv("DATABASE_URL", NOWHERE);
    expect(driverOf(await getDb())).toBe("pg");
  });

  it("refuses to start in production without an address", async () => {
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("NODE_ENV", "production");
    await expect(getDb()).rejects.toThrow("DATABASE_URL is not set");
  });

  it("rejects a database that was not made by the client", () => {
    expect(() => driverOf({} as Db)).toThrow();
  });
});

describe("the embedded database", () => {
  it("is migrated and seeded on first use, and left alone once complete", async () => {
    vi.stubEnv("DATABASE_URL", "pglite://memory");
    const db = await getDb();
    expect(driverOf(db)).toBe("pglite");
    const [first] = await db.select().from(restaurants).limit(1);
    expect(first).toBeDefined();
    const { ensureCatalogue } = await import("@/server/db/seed");
    await db.update(restaurants).set({ name: "Renamed by hand" }).where(eq(restaurants.id, first!.id));
    await ensureCatalogue(db);
    expect((await db.select().from(restaurants).where(eq(restaurants.id, first!.id)))[0]!.name).toBe("Renamed by hand");
  }, SLOW);

  it("keeps its data in .data/pglite when no address is set", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "pglite-"));
    try {
      vi.stubEnv("DATABASE_URL", "");
      vi.stubEnv("NODE_ENV", "development");
      await mkdir(path.join(home, ".data"));
      vi.spyOn(process, "cwd").mockReturnValue(home);
      const db = await getDb();
      expect(driverOf(db)).toBe("pglite");
      expect((await readdir(path.join(home, ".data", "pglite"))).length).toBeGreaterThan(0);
    } finally {
      vi.restoreAllMocks();
      globalThis.__twiggyDb = undefined;
      await rm(home, { recursive: true, force: true });
    }
  }, SLOW);

  it("keeps its data in the directory the address names", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "pglite-"));
    const dir = path.join(home, "chosen");
    try {
      vi.stubEnv("DATABASE_URL", `pglite://${dir}`);
      expect(driverOf(await getDb())).toBe("pglite");
      expect((await readdir(dir)).length).toBeGreaterThan(0);
    } finally {
      globalThis.__twiggyDb = undefined;
      await rm(home, { recursive: true, force: true });
    }
  }, SLOW);
});
