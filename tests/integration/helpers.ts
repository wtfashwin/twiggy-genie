import { randomUUID } from "node:crypto";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { loadDataset } from "@/server/dataset";
import { openPglite, openPostgres, setDb, type Db } from "@/server/db/client";
import { migrateDb } from "@/server/db/migrate";
import { seedCatalogue } from "@/server/db/seed";

/**
 * A fresh database, migrated and seeded, installed as the app database. In-memory PGlite by default.
 * With TEST_DATABASE_URL set, a new database on that Postgres server, through the production driver.
 */
export async function setupDb(): Promise<Db> {
  const server = process.env.TEST_DATABASE_URL;
  const db = server ? await openPostgres(await createTestDatabase(server)) : await openPglite();
  await migrateDb(db);
  await seedCatalogue(db, await loadDataset());
  setDb(db);
  globalThis.__twiggyCatalogue = undefined;
  return db;
}

/** Creates an empty database for one test file on the server at `serverUrl`; returns its URL. */
export async function createTestDatabase(serverUrl: string): Promise<string> {
  const { Client: PgClient } = await import("pg");
  const name = `twiggy_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new PgClient({ connectionString: serverUrl });
  await admin.connect();
  try {
    await admin.query(`create database ${name}`);
  } finally {
    await admin.end();
  }
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

export interface Profile {
  diet: string;
  allergens?: string[];
  city: string;
  budget?: number | null;
}

export async function evalTokenResponse(body: unknown): Promise<Response> {
  const { POST } = await import("@/app/api/eval/token/route");
  return POST(
    new Request("http://twiggy.test/api/eval/token", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

export async function mintToken(profile: Profile): Promise<string> {
  const res = await evalTokenResponse(profile);
  if (res.status !== 200) throw new Error(`eval token failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { token: string }).token;
}

/** Serves a request with the app's route handlers in-process, as the deployed server would. */
export async function appFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const path = new URL(request.url).pathname;
  if (path === "/api/eval/token") return (await import("@/app/api/eval/token/route")).POST(request);
  if (path === "/mcp") {
    const route = await import("@/app/mcp/route");
    if (request.method === "OPTIONS") return route.OPTIONS();
    if (request.method === "GET") return route.GET(request);
    if (request.method === "DELETE") return route.DELETE(request);
    return route.POST(request);
  }
  return new Response(null, { status: 404 });
}

/** A real MCP SDK client whose HTTP requests go straight into the Next.js route handlers. */
export async function connect(token: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL("http://twiggy.test/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: appFetch,
  });
  const client = new Client({ name: "twiggy-tests", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

export type ToolOutcome<T = Record<string, unknown>> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string; hint?: string; [k: string]: unknown } };

export async function call<T = Record<string, unknown>>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolOutcome<T>> {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as { type: string; text: string }[])[0]?.text ?? "{}";
  if (res.isError) return { ok: false, error: JSON.parse(text).error };
  return { ok: true, data: res.structuredContent as T };
}

export async function expectOk<T = Record<string, unknown>>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const out = await call<T>(client, name, args);
  if (!out.ok) throw new Error(`${name} failed: ${JSON.stringify(out.error)}`);
  return out.data;
}

export async function expectError(client: Client, name: string, args: Record<string, unknown> = {}): Promise<{ code: string; message: string; [k: string]: unknown }> {
  const out = await call(client, name, args);
  if (out.ok) throw new Error(`${name} unexpectedly succeeded: ${JSON.stringify(out.data).slice(0, 300)}`);
  return out.error;
}
