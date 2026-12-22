import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { ADDRESS_LINE_MAX, MAX_BUDGET_INR } from "@/core/constants";
import { driverOf, MIGRATIONS_FOLDER, openPglite, openPostgres, type Db } from "@/server/db/client";

import { createTestDatabase, setupDb } from "./helpers";

let db: Db;
beforeAll(async () => {
  db = await setupDb();
});

const run = (text: string) => db.execute(sql.raw(text));

/** Runs the migrations in `folder` with the migrator that matches the driver (PGlite, or TEST_DATABASE_URL's Postgres). */
async function migrateFrom(target: Db, folder: string): Promise<void> {
  if (driverOf(target) === "pglite") {
    await (await import("drizzle-orm/pglite/migrator")).migrate(target as never, { migrationsFolder: folder });
  } else {
    await (await import("drizzle-orm/node-postgres/migrator")).migrate(target as never, { migrationsFolder: folder });
  }
}

async function failsOn(text: string): Promise<string> {
  try {
    await run(text);
  } catch (error) {
    // drizzle wraps the driver error; the constraint name is in the cause chain.
    for (let e = error as { message?: string; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
      const name = /violates check constraint "(\w+)"/.exec(e.message ?? "")?.[1];
      if (name) return name;
    }
    throw error;
  }
  return "accepted";
}

let seq = 0;
async function insertUser(email: string | null = null): Promise<string> {
  const id = `usr_schema_${++seq}`;
  await run(`insert into users (id, email) values ('${id}', ${email === null ? "null" : `'${email}'`})`);
  return id;
}

const profileSql = (userId: string, over: Record<string, string> = {}) => {
  const cols: Record<string, string> = { user_id: `'${userId}'`, diet: "'veg'", city: "'Pune'", address_label: "'x'", lat: "18.5", lng: "73.8", ...over };
  return `insert into profiles (${Object.keys(cols).join(", ")}) values (${Object.values(cols).join(", ")})`;
};

describe("migration 0003 CHECK constraints", () => {
  it.each([
    ["budget 0", { budget_inr: "0" }, "profiles_budget_chk"],
    ["budget -5", { budget_inr: "-5" }, "profiles_budget_chk"],
    ["budget over the cap", { budget_inr: String(MAX_BUDGET_INR + 1) }, "profiles_budget_chk"],
    ["lat 91", { lat: "91" }, "profiles_lat_chk"],
    ["lng 181", { lng: "181" }, "profiles_lng_chk"],
    ["address line over the cap", { address_line: `'${"a".repeat(ADDRESS_LINE_MAX + 1)}'` }, "profiles_addr_line_chk"],
    ["empty address line", { address_line: "''" }, "profiles_addr_line_chk"],
    ["bad h3 string", { h3_cell: "'not-a-cell'" }, "profiles_h3_chk"],
    ["upper-case h3", { h3_cell: "'8860145B49FFFFF'" }, "profiles_h3_chk"],
    ["unknown diet", { diet: "'vegan'" }, "profiles_diet_chk"],
  ])("rejects %s on %s", async (_name, over, constraint) => {
    expect(await failsOn(profileSql(await insertUser(), over))).toBe(constraint);
  });

  it("rejects an upper-case email", async () => {
    expect(await failsOn(`insert into users (id, email) values ('usr_schema_upper', 'Mixed@Example.com')`)).toBe("users_email_lower_chk");
  });

  it("accepts the edges of every rule", async () => {
    const edges: Record<string, string>[] = [
      { budget_inr: "1" },
      { budget_inr: String(MAX_BUDGET_INR) },
      { lat: "-90", lng: "-180" },
      { lat: "90", lng: "180" },
      { address_line: `'${"a".repeat(ADDRESS_LINE_MAX)}'`, h3_cell: "'8860145b49fffff'" },
    ];
    for (const over of edges) expect(await failsOn(profileSql(await insertUser(), over))).toBe("accepted");
  });

  it("keeps each CHECK literal equal to the constant the code uses", async () => {
    const { rows } = (await run(`select conname, pg_get_constraintdef(oid) as def from pg_constraint where conname in ('profiles_budget_chk', 'profiles_addr_line_chk')`)) as unknown as {
      rows: { conname: string; def: string }[];
    };
    const defs = Object.fromEntries(rows.map((r) => [r.conname, r.def]));
    expect(Number(/<= (\d+)\)/.exec(defs.profiles_budget_chk!)?.[1])).toBe(MAX_BUDGET_INR);
    expect(Number(/<= (\d+)\)/.exec(defs.profiles_addr_line_chk!)?.[1])).toBe(ADDRESS_LINE_MAX);
  });
});

describe("migration 0003 over legacy rows", () => {
  it("normalises mixed-case emails, out-of-range budgets and coordinates without an error", async () => {
    // A database that stops at migration 0002 and holds rows the new CHECKs would refuse.
    const folder = await mkdtemp(path.join(tmpdir(), "twg-mig-"));
    await cp(MIGRATIONS_FOLDER, folder, { recursive: true });
    const journalPath = path.join(folder, "meta", "_journal.json");
    const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: { idx: number }[] };
    const upTo2 = { ...journal, entries: journal.entries.filter((e) => e.idx <= 2) };
    await writeFile(journalPath, JSON.stringify(upTo2));
    const server = process.env.TEST_DATABASE_URL;
    const legacy = server ? await openPostgres(await createTestDatabase(server)) : await openPglite();
    await migrateFrom(legacy, folder);
    await legacy.execute(sql`insert into users (id, email) values ('u1', 'Asha@Example.COM'), ('u2', 'ravi@example.com')`);
    await legacy.execute(sql`insert into profiles (user_id, diet, city, address_label, lat, lng, budget_inr) values
      ('u1', 'veg', 'Pune', 'x', 18.5, 73.8, 0), ('u2', 'nonveg', 'Pune', 'y', 95, -200, 5000000)`);

    await migrateFrom(legacy, MIGRATIONS_FOLDER);

    const users = (await legacy.execute(sql`select id, email from users order by id`)) as unknown as { rows: { id: string; email: string }[] };
    expect(users.rows.map((r) => r.email)).toEqual(["asha@example.com", "ravi@example.com"]);
    const profiles = (await legacy.execute(sql`select user_id, budget_inr, lat, lng, h3_cell, address_line from profiles order by user_id`)) as unknown as {
      rows: { user_id: string; budget_inr: number | null; lat: number; lng: number; h3_cell: string | null; address_line: string | null }[];
    };
    expect(profiles.rows).toEqual([
      { user_id: "u1", budget_inr: null, lat: 18.5, lng: 73.8, h3_cell: null, address_line: null },
      { user_id: "u2", budget_inr: null, lat: 90, lng: -180, h3_cell: null, address_line: null },
    ]);
  });
});
