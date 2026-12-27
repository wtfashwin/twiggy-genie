import { getTableName, is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import * as schema from "@/server/db/schema";

const tables: PgTable[] = Object.values(schema).filter((x) => is(x, PgTable)) as unknown as PgTable[];

describe("database schema definition", () => {
  it("defines tables, each with a distinct name", () => {
    expect(tables.length).toBeGreaterThan(0);
    const names = tables.map((t) => getTableName(t));
    expect(new Set(names).size).toBe(names.length);
  });

  it("points every foreign key at a column of a table in this schema", () => {
    const known = new Map<string, Set<string>>(tables.map((t) => [getTableName(t), new Set(getTableConfig(t).columns.map((c) => c.name))]));
    let seen = 0;
    for (const table of tables) {
      for (const fk of getTableConfig(table).foreignKeys) {
        const ref = fk.reference();
        seen++;
        expect(known.has(getTableName(ref.foreignTable)), `${getTableName(table)} references an unknown table`).toBe(true);
        for (const column of ref.foreignColumns) expect(known.get(getTableName(ref.foreignTable))!.has(column.name)).toBe(true);
        expect(ref.columns.length).toBe(ref.foreignColumns.length);
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  it("names every index and check constraint once, because Postgres keeps those names unique per schema", () => {
    const names: string[] = [];
    for (const table of tables) {
      const cfg = getTableConfig(table);
      names.push(...cfg.indexes.map((i) => i.config.name!), ...cfg.checks.map((c) => c.name), ...cfg.uniqueConstraints.map((u) => u.name!).filter(Boolean));
    }
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(names).size).toBe(names.length);
  });

  it("gives every index and constraint columns or an expression that exist on its table", () => {
    for (const table of tables) {
      const cfg = getTableConfig(table);
      const own = new Set(cfg.columns.map((c) => c.name));
      for (const index of cfg.indexes) {
        for (const column of index.config.columns) if ("name" in column) expect(own.has(column.name as string), `${cfg.name}.${index.config.name}`).toBe(true);
      }
      for (const pk of cfg.primaryKeys) for (const column of pk.columns) expect(own.has(column.name)).toBe(true);
    }
  });
});
