import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { CITIES } from "@/core/constants";
import { resetConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { apiTokens } from "@/server/db/schema";
import { issueApiToken, verifyApiToken } from "@/server/services/tokens";
import { createEvalUser, normalizeProfile } from "@/server/services/users";

import { setupDb } from "./helpers";

const [homeCity] = CITIES;

beforeAll(async () => {
  await setupDb();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetConfig();
});

describe("the verified-token cache", () => {
  it("holds at most the configured number of tokens, dropping the oldest first", async () => {
    const limit = 100;
    vi.stubEnv("TOKEN_CACHE_MAX_ENTRIES", String(limit));
    resetConfig();
    const db = await getDb();
    const { userId } = await createEvalUser(normalizeProfile({ diet: "veg", city: homeCity }));
    const tokens: string[] = [];
    for (let i = 0; i < limit + 1; i++) tokens.push((await issueApiToken(db, userId, `cache ${i}`)).token);
    for (const token of tokens) expect(await verifyApiToken(token)).toMatchObject({ userId });
    // A token revoked behind the cache's back keeps working while it is cached, and stops once it was dropped.
    await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.userId, userId));
    expect(await verifyApiToken(tokens[0]!)).toBeUndefined();
    expect(await verifyApiToken(tokens[tokens.length - 1]!)).toMatchObject({ userId });
  });
});

describe("with the token cache turned off", () => {
  it("checks the database on every request, so a revoked token stops working at once", async () => {
    vi.stubEnv("TOKEN_CACHE_TTL_SECONDS", "0");
    resetConfig();
    const db = await getDb();
    const { userId } = await createEvalUser(normalizeProfile({ diet: "veg", city: homeCity }));
    const { token } = await issueApiToken(db, userId, "uncached");
    expect(await verifyApiToken(token)).toMatchObject({ userId });
    await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.userId, userId));
    expect(await verifyApiToken(token)).toBeUndefined();
  });
});
