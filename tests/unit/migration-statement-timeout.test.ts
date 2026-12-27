import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getConfig } from "@/server/config";
import { MIGRATIONS_FOLDER, openPostgres, openPglite } from "@/server/db/client";
import { migrateDb } from "@/server/db/migrate";

const migrate = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("drizzle-orm/node-postgres/migrator", () => ({ migrate }));

// A server nothing listens on: the pool is lazy and the migrator and queries are replaced below.
const NOWHERE = "postgres://user:secret@127.0.0.1:1/twiggy";

afterEach(() => {
  vi.restoreAllMocks();
  migrate.mockClear();
});

async function postgresDb() {
  const db = await openPostgres(NOWHERE);
  const pool = (db as unknown as { $client: { end: () => Promise<void> } }).$client;
  return { db, close: () => pool.end() };
}

describe("migrating a Postgres database", () => {
  it("runs the migrations, then sets the database's statement timeout from the settings", async () => {
    const { db, close } = await postgresDb();
    const execute = vi.spyOn(db, "execute").mockResolvedValue(undefined as never);
    await migrateDb(db);
    expect(migrate).toHaveBeenCalledWith(db, { migrationsFolder: MIGRATIONS_FOLDER });
    expect(execute).toHaveBeenCalledTimes(1);
    const statement = new PgDialect().sqlToQuery(execute.mock.calls[0]![0] as never).sql;
    expect(statement).toContain("statement_timeout");
    expect(statement).toContain(String(getConfig().database.statementTimeoutMs));
    await close();
  });

  it("warns, and carries on, when the role may not change the database setting", async () => {
    const { db, close } = await postgresDb();
    vi.spyOn(db, "execute").mockRejectedValue(new Error("permission denied to alter database"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(migrateDb(db)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]![0]);
    expect(message).toContain("permission denied to alter database");
    expect(message).toContain(String(getConfig().database.statementTimeoutMs));
    await close();
  });

  it("warns with the plain text of a failure that is not an Error", async () => {
    const { db, close } = await postgresDb();
    vi.spyOn(db, "execute").mockRejectedValue("pooler refused");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await migrateDb(db);
    expect(String(warn.mock.calls[0]![0])).toContain("pooler refused");
    await close();
  });

  it("does not touch the statement timeout of an embedded database", async () => {
    const db = await openPglite();
    const execute = vi.spyOn(db, "execute");
    await migrateDb(db);
    expect(migrate).not.toHaveBeenCalled();
    const sqls = execute.mock.calls.map((c) => new PgDialect().sqlToQuery(c[0] as never).sql);
    expect(sqls.some((q) => q.includes("statement_timeout"))).toBe(false);
  });
});
