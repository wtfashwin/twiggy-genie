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

const restaurantSql = (id: string, over: Record<string, string> = {}) => {
  const cols: Record<string, string> = { id: `'${id}'`, name: "'r'", city: "'Pune'", cuisine: "'Biryani'", description_raw: "'d'", description_clean: "'d'", lat: "18.5", lng: "73.8", rating: "4", open_hours: "'9-5'", is_open: "true", price_band: "1", ...over };
  return `insert into restaurants (${Object.keys(cols).join(", ")}) values (${Object.values(cols).join(", ")})`;
};
const dishSql = (id: string, restaurantId: string, over: Record<string, string> = {}) => {
  const cols: Record<string, string> = { id: `'${id}'`, restaurant_id: `'${restaurantId}'`, name: "'d'", base_name: "'d'", veg_type: "'veg'", jain_friendly: "false", spice_level: "1", allergens: "'{}'", price_inr: "100", prep_minutes: "10", rating: "4", ...over };
  return `insert into dishes (${Object.keys(cols).join(", ")}) values (${Object.values(cols).join(", ")})`;
};

describe("migration 0006 CHECK constraints on enum-like text columns", () => {
  let n = 0;
  it.each([
    ["profile city", (u: string) => profileSql(u, { city: "'Atlantis'" }), "profiles_city_chk"],
    ["profile allergen", (u: string) => profileSql(u, { allergens: "'{peanut,mushroom}'" }), "profiles_allergens_chk"],
  ])("rejects an unknown %s", async (_name, make, constraint) => {
    expect(await failsOn(make(await insertUser()))).toBe(constraint);
  });

  it("rejects unknown restaurant and dish values and accepts known ones", async () => {
    const id = `rst_chk_${++n}`;
    expect(await failsOn(restaurantSql(id, { city: "'Atlantis'" }))).toBe("restaurants_city_chk");
    expect(await failsOn(restaurantSql(id, { cuisine: "'Martian'" }))).toBe("restaurants_cuisine_chk");
    expect(await failsOn(restaurantSql(id))).toBe("accepted");
    expect(await failsOn(dishSql("d_chk_1", id, { veg_type: "'vegan'" }))).toBe("dishes_veg_type_chk");
    expect(await failsOn(dishSql("d_chk_2", id, { allergens: "'{peanut,mushroom}'" }))).toBe("dishes_allergens_chk");
    expect(await failsOn(dishSql("d_chk_3", id, { allergens: "'{peanut,egg}'" }))).toBe("accepted");
    expect(await failsOn(profileSql(await insertUser(), { allergens: "'{peanut,tree_nut}'" }))).toBe("accepted");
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

describe("migration 0006 over legacy rows", () => {
  it("migrates past a row with an unknown city and still refuses new ones", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "twg-mig-"));
    await cp(MIGRATIONS_FOLDER, folder, { recursive: true });
    const journalPath = path.join(folder, "meta", "_journal.json");
    const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: { idx: number }[] };
    await writeFile(journalPath, JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx <= 5) }));
    const server = process.env.TEST_DATABASE_URL;
    const legacy = server ? await openPostgres(await createTestDatabase(server)) : await openPglite();
    await migrateFrom(legacy, folder);
    await legacy.execute(sql`insert into users (id) values ('u1')`);
    await legacy.execute(sql`insert into profiles (user_id, diet, city, address_label, lat, lng) values ('u1', 'veg', 'Atlantis', 'x', 18.5, 73.8)`);

    await migrateFrom(legacy, MIGRATIONS_FOLDER);

    const rows = (await legacy.execute(sql`select city from profiles`)) as unknown as { rows: { city: string }[] };
    expect(rows.rows).toEqual([{ city: "Atlantis" }]);
    await legacy.execute(sql`insert into users (id) values ('u2')`);
    await expect(legacy.execute(sql`insert into profiles (user_id, diet, city, address_label, lat, lng) values ('u2', 'veg', 'Atlantis', 'x', 18.5, 73.8)`)).rejects.toThrow();
  });
});

describe("migration 0007 CHECK constraints on money, quantity and password", () => {
  let n = 0;
  async function cartUser(): Promise<{ userId: string; dishId: string; restaurantId: string }> {
    const userId = await insertUser();
    await run(`insert into carts (user_id) values ('${userId}')`);
    const restaurantId = `rst_0007_${++n}`;
    await run(restaurantSql(restaurantId));
    const dishId = `d_0007_${n}`;
    await run(dishSql(dishId, restaurantId));
    return { userId, dishId, restaurantId };
  }

  it("refuses a zero or negative cart quantity", async () => {
    const { userId, dishId } = await cartUser();
    expect(await failsOn(`insert into cart_items (user_id, dish_id, qty) values ('${userId}', '${dishId}', 0)`)).toBe("cart_items_qty_chk");
    expect(await failsOn(`insert into cart_items (user_id, dish_id, qty) values ('${userId}', '${dishId}', -1)`)).toBe("cart_items_qty_chk");
    expect(await failsOn(`insert into cart_items (user_id, dish_id, qty) values ('${userId}', '${dishId}', 1)`)).toBe("accepted");
  });

  it("refuses a negative dish price, order total, confirmation total and refund", async () => {
    const { userId, restaurantId } = await cartUser();
    expect(await failsOn(dishSql(`d_0007_neg${n}`, restaurantId, { price_inr: "-1" }))).toBe("dishes_price_chk");
    const order = (id: string, total: number, refund: string) =>
      `insert into orders (id, user_id, restaurant_id, restaurant_name, items, total_inr, address, eta_minutes, schedule, confirmation_id, placed_at, refund_inr)
       values ('${id}', '${userId}', '${restaurantId}', 'r', '[]', ${total}, '{}', 10, '{}', 'c_${id}', now(), ${refund})`;
    expect(await failsOn(order(`o_neg${n}`, -1, "null"))).toBe("orders_total_chk");
    expect(await failsOn(order(`o_ref${n}`, 0, "-5"))).toBe("orders_refund_chk");
    expect(await failsOn(order(`o_ok${n}`, 0, "0"))).toBe("accepted");
    expect(
      await failsOn(`insert into confirmations (id, user_id, cart_version, items_hash, snapshot, total_inr, expires_at) values ('cf_neg${n}', '${userId}', 1, 'h', '{}', -1, now())`),
    ).toBe("confirmations_total_chk");
  });

  it("refuses a password without an email, and allows the other three combinations", async () => {
    expect(await failsOn(`insert into users (id, password_hash) values ('usr_pw_only', 'x')`)).toBe("users_password_needs_email_chk");
    expect(await failsOn(`insert into users (id) values ('usr_pw_none')`)).toBe("accepted");
    expect(await failsOn(`insert into users (id, email) values ('usr_email_only', 'g@example.com')`)).toBe("accepted");
    expect(await failsOn(`insert into users (id, email, password_hash) values ('usr_both', 'b@example.com', 'x')`)).toBe("accepted");
  });
});

describe("migration 0007 over legacy rows", () => {
  it("migrates past rows with a zero quantity, negative total and password without email, and still refuses new ones", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "twg-mig-"));
    await cp(MIGRATIONS_FOLDER, folder, { recursive: true });
    const journalPath = path.join(folder, "meta", "_journal.json");
    const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: { idx: number }[] };
    await writeFile(journalPath, JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx <= 6) }));
    const server = process.env.TEST_DATABASE_URL;
    const legacy = server ? await openPostgres(await createTestDatabase(server)) : await openPglite();
    await migrateFrom(legacy, folder);
    await legacy.execute(sql.raw(restaurantSql("r1")));
    await legacy.execute(sql.raw(dishSql("d1", "r1")));
    await legacy.execute(sql`insert into users (id, password_hash) values ('u1', 'x')`);
    await legacy.execute(sql`insert into carts (user_id) values ('u1')`);
    await legacy.execute(sql`insert into cart_items (user_id, dish_id, qty) values ('u1', 'd1', 0)`);
    await legacy.execute(sql`insert into orders (id, user_id, restaurant_id, restaurant_name, items, total_inr, address, eta_minutes, schedule, confirmation_id, placed_at)
      values ('o1', 'u1', 'r1', 'r', '[]', -10, '{}', 10, '{}', 'c1', now())`);

    await migrateFrom(legacy, MIGRATIONS_FOLDER);

    const rows = (await legacy.execute(sql`select qty from cart_items`)) as unknown as { rows: { qty: number }[] };
    expect(rows.rows).toEqual([{ qty: 0 }]);
    await expect(legacy.execute(sql`insert into users (id, password_hash) values ('u2', 'x')`)).rejects.toThrow();
    await legacy.execute(sql`insert into users (id, email) values ('u3', 'a@example.com')`);
    await legacy.execute(sql`insert into carts (user_id) values ('u3')`);
    await expect(legacy.execute(sql`insert into cart_items (user_id, dish_id, qty) values ('u3', 'd1', 0)`)).rejects.toThrow();
    await expect(legacy.execute(sql`update orders set total_inr = -20 where id = 'o1'`)).rejects.toThrow();
    // Once the old rows are fixed, VALIDATE succeeds.
    await legacy.execute(sql`update orders set total_inr = 0 where id = 'o1'`);
    await legacy.execute(sql`alter table orders validate constraint orders_total_chk`);
  });
});
