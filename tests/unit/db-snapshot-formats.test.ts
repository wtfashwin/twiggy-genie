import { describe, expect, it } from "vitest";

import type { Db } from "@/server/db/client";
import { describe as describeSnapshot, differences, snapshotDb, type DbSnapshot } from "@/server/db/status";

const row = { version: "16.2", migrations: "3", last: "abcdef123456", restaurants: "10", dishes: "40", fingerprint: "f".repeat(32) };

/** A database stand-in that answers every query with `result`. */
const answering = (result: unknown) => ({ execute: async () => result }) as unknown as Db;

const snapshot = (over: Partial<DbSnapshot> = {}): DbSnapshot => ({
  version: "16.2",
  migrations: 3,
  lastMigration: "abcdef123456",
  restaurants: 10,
  dishes: 40,
  catalogue: "f".repeat(32),
  ...over,
});

describe("snapshotDb result shapes", () => {
  it("reads the same snapshot from node-postgres results and from a bare array of rows", async () => {
    const fromRows = await snapshotDb(answering({ rows: [row] }));
    const fromArray = await snapshotDb(answering([row]));
    expect(fromArray).toEqual(fromRows);
    expect(fromRows).toEqual({ version: row.version, migrations: Number(row.migrations), lastMigration: row.last, restaurants: Number(row.restaurants), dishes: Number(row.dishes), catalogue: row.fingerprint });
  });

  it("keeps a missing last migration as null", async () => {
    expect((await snapshotDb(answering([{ ...row, last: null }]))).lastMigration).toBeNull();
  });
});

describe("differences between snapshots", () => {
  it("names the migrations when their count or their newest hash differs", () => {
    expect(differences(snapshot(), snapshot({ migrations: 4 }))).toEqual(["migrations"]);
    expect(differences(snapshot(), snapshot({ lastMigration: "000000000000" }))).toEqual(["migrations"]);
  });

  it("names row counts for either table, and ignores the server version", () => {
    expect(differences(snapshot(), snapshot({ restaurants: 11 }))).toEqual(["row counts"]);
    expect(differences(snapshot(), snapshot({ dishes: 41 }))).toEqual(["row counts"]);
    expect(differences(snapshot(), snapshot({ version: "17.0" }))).toEqual([]);
  });

  it("lists every part that differs, in a fixed order", () => {
    const other = snapshot({ migrations: 9, restaurants: 99, catalogue: "0".repeat(32) });
    expect(differences(snapshot(), other)).toEqual(["migrations", "row counts", "catalogue content"]);
  });
});

describe("describe", () => {
  it("prints the label and every number of the snapshot", () => {
    const s = snapshot();
    const text = describeSnapshot("local", s);
    expect(text.split("\n")[0]).toBe("local");
    for (const value of [s.version, s.migrations, s.lastMigration!, s.restaurants, s.dishes, s.catalogue]) expect(text).toContain(String(value));
  });

  it("says there is no migration when none was applied", () => {
    const text = describeSnapshot("fresh", snapshot({ migrations: 0, lastMigration: null }));
    expect(text).not.toContain("null");
    expect(text).toContain("none");
  });
});
