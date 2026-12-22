/**
 * Read-only check of the catalogue schema and data. Prints one block for DATABASE_URL and, when set,
 * one for COMPARE_DATABASE_URL, then whether the two are in sync. Exit 1 when they differ.
 *
 *   DATABASE_URL=<local> COMPARE_DATABASE_URL=<cloud> pnpm db:status
 *
 * Never prints a URL: errors are reduced to a label and a code, since a driver message can carry the host.
 */
import { existsSync } from "node:fs";

import { openPglite, openPostgres, type Db } from "@/server/db/client";
import { describe, differences, snapshotDb } from "@/server/db/status";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

async function open(url: string): Promise<Db> {
  if (/^postgres(ql)?:\/\//.test(url)) return openPostgres(url);
  if (url.startsWith("pglite://")) {
    const dir = url.slice("pglite://".length);
    return openPglite(dir === "memory" ? undefined : dir);
  }
  throw new Error("expected postgres://, postgresql:// or pglite://");
}

async function read(label: string, url: string | undefined) {
  if (!url) return undefined;
  try {
    return await snapshotDb(await open(url));
  } catch (error) {
    const code = (error as { code?: string }).code;
    console.error(`${label}: could not read the database${code ? ` (${code})` : ""}`);
    process.exit(2);
  }
}

const main = await read("DATABASE_URL", process.env.DATABASE_URL ?? "pglite://.data/pglite");
const other = await read("COMPARE_DATABASE_URL", process.env.COMPARE_DATABASE_URL);
console.log(describe("DATABASE_URL", main!));
if (other) console.log(describe("COMPARE_DATABASE_URL", other));
let code = 0;
if (other) {
  const diff = differences(main!, other);
  code = diff.length ? 1 : 0;
  console.log(diff.length ? `DIFFERENT: ${diff.join(", ")} differ` : "IN SYNC: same migrations and same catalogue");
}
process.exit(code);
