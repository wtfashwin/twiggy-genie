import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { CITIES } from "@/core/constants";
import { resetConfig } from "@/server/config";
import { getDb, type Db } from "@/server/db/client";
import { toolCalls } from "@/server/db/schema";
import { hitRateLimit, logToolCall } from "@/server/services/telemetry";
import { createEvalUser, normalizeProfile } from "@/server/services/users";

import { setupDb } from "./helpers";

const [homeCity] = CITIES;

let db: Db;
let userId: string;
beforeAll(async () => {
  await setupDb();
  db = await getDb();
  userId = (await createEvalUser(normalizeProfile({ diet: "veg", city: homeCity }))).userId;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetConfig();
});

const rowsFor = (tool: string) => db.select().from(toolCalls).where(eq(toolCalls.tool, tool));
const entry = (tool: string, over: Partial<Parameters<typeof logToolCall>[0]> = {}) => ({ userId, tool, args: {}, ok: true, ms: 3, ...over });

describe("logging tool calls at a sampled rate", () => {
  it("keeps a call whose draw is under the rate and drops one whose draw is over it", async () => {
    vi.stubEnv("TOOL_LOG_SAMPLE_RATE", "0.5");
    resetConfig();
    const dropped = `dropped-${randomUUID()}`;
    const kept = `kept-${randomUUID()}`;
    vi.spyOn(Math, "random").mockReturnValue(0.9);
    logToolCall(entry(dropped));
    vi.spyOn(Math, "random").mockReturnValue(0.1);
    logToolCall(entry(kept));
    await vi.waitFor(async () => expect(await rowsFor(kept)).toHaveLength(1));
    expect(await rowsFor(dropped)).toHaveLength(0);
  });

  it("stores the client that made the call, and null when none was named", async () => {
    const named = `named-${randomUUID()}`;
    const anonymous = `anonymous-${randomUUID()}`;
    logToolCall(entry(named, { client: "genie" }));
    logToolCall(entry(anonymous));
    await vi.waitFor(async () => {
      expect(await rowsFor(named)).toHaveLength(1);
      expect(await rowsFor(anonymous)).toHaveLength(1);
    });
    expect((await rowsFor(named))[0]!.client).toBe("genie");
    expect((await rowsFor(anonymous))[0]!.client).toBeNull();
  });
});

describe("hitRateLimit when the database returns no counts", () => {
  it("treats the missing counts as zero and allows the request within the window", async () => {
    vi.spyOn(db, "execute").mockResolvedValue({ rows: [] } as never);
    const rule = { windowMs: 60_000, limit: 3 };
    const result = await hitRateLimit(`k-${randomUUID()}`, rule);
    expect(result.allowed).toBe(true);
    expect(result.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(result.retryAfterSeconds).toBeLessThanOrEqual(rule.windowMs / 1000);
  });
});
