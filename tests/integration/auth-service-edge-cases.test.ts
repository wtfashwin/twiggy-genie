import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { PASSWORD_MIN_LENGTH } from "@/core/constants";
import { getConfig } from "@/server/config";
import { getDb, type Db } from "@/server/db/client";
import { sessions, users } from "@/server/db/schema";
import { sha256Hex } from "@/server/ids";
import { authenticateRequest, changePassword, getAccount, logOut, SESSION_COOKIE, sameOrigin, signUp } from "@/server/services/auth";
import { issueApiToken, verifyApiToken } from "@/server/services/tokens";

import { setupDb } from "./helpers";

let db: Db;
beforeAll(async () => {
  await setupDb();
  db = await getDb();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const password = (tag: string) => `${tag}-`.padEnd(PASSWORD_MIN_LENGTH + 4, "x");
const newAccount = async () => {
  const pw = password("first");
  const { userId, session } = await signUp({ email: `${randomUUID()}@example.test`, password: pw });
  return { userId, session, pw };
};
const sessionCount = async (userId: string) => (await db.select().from(sessions).where(eq(sessions.userId, userId))).length;

describe("signUp", () => {
  it("passes on a database failure that is not a duplicate email, instead of calling it a duplicate", async () => {
    const failure = new Error("connection lost");
    vi.spyOn(db, "transaction").mockRejectedValueOnce(failure);
    await expect(signUp({ email: `${randomUUID()}@example.test`, password: password("x") })).rejects.toBe(failure);
  });

  it("calls a duplicate email a duplicate, even when the database error is wrapped", async () => {
    const { pw } = await newAccount();
    const email = `${randomUUID()}@example.test`;
    await signUp({ email, password: pw });
    await expect(signUp({ email, password: pw })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });
});

describe("logOut", () => {
  it("does nothing, and fails nothing, when there is no session cookie", async () => {
    const { userId } = await newAccount();
    await expect(logOut(undefined)).resolves.toBeUndefined();
    expect(await sessionCount(userId)).toBe(1);
  });

  it("ends only the session it was given", async () => {
    const { userId, session } = await newAccount();
    await logOut(session);
    expect(await sessionCount(userId)).toBe(0);
  });
});

describe("changePassword without knowing the current session", () => {
  it("signs out every session, since none is the one in use", async () => {
    const { userId, session, pw } = await newAccount();
    const [row] = await db.select().from(sessions).where(eq(sessions.idHash, sha256Hex(session)));
    expect(row!.userId).toBe(userId);
    const lifetime = row!.expiresAt.getTime() - Date.now();
    expect(lifetime).toBeLessThanOrEqual(getConfig().sessionTtlMs);
    expect(lifetime).toBeGreaterThan(getConfig().sessionTtlMs - 60_000);
    await changePassword(userId, undefined, { current_password: pw, new_password: password("second") });
    expect(await sessionCount(userId)).toBe(0);
  });

  it("keeps the session in use and ends the others when it is known", async () => {
    const { userId, session, pw } = await newAccount();
    await db.insert(sessions).values({ idHash: sha256Hex(`other-${randomUUID()}`), userId, expiresAt: new Date(Date.now() + getConfig().sessionTtlMs) });
    await changePassword(userId, session, { current_password: pw, new_password: password("second") });
    const left = await db.select().from(sessions).where(eq(sessions.userId, userId));
    expect(left.map((s) => s.idHash)).toEqual([sha256Hex(session)]);
  });
});

describe("getAccount", () => {
  it("asks an unknown account to log in again", async () => {
    await expect(getAccount(randomUUID())).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});

describe("sameOrigin behind a proxy", () => {
  const post = (headers: Record<string, string>) => new Request("http://twiggy.test/api/x", { method: "POST", headers });

  it("trusts the forwarded host only on Vercel", () => {
    const forwarded = { origin: "https://public.example", "x-forwarded-host": "public.example", host: "internal.local" };
    expect(sameOrigin(post(forwarded))).toBe(false);
    vi.stubEnv("VERCEL", "1");
    expect(sameOrigin(post(forwarded))).toBe(true);
  });

  it("refuses an origin that is not a URL", () => {
    expect(sameOrigin(post({ origin: "not a url", host: "twiggy.test", "sec-fetch-site": "same-origin" }))).toBe(false);
  });
});

describe("authenticateRequest with a token whose owner is gone", () => {
  it("returns nobody, even while the token is still in the cache", async () => {
    const { userId } = await newAccount();
    const { token } = await issueApiToken(db, userId, "orphan");
    expect(await verifyApiToken(token)).toMatchObject({ userId });
    await db.delete(users).where(eq(users.id, userId));
    const request = new Request("http://twiggy.test/api/me", { headers: { authorization: `Bearer ${token}` } });
    expect(await authenticateRequest(request)).toBeUndefined();
  });

  it("does not read a session cookie sent without a matching origin", async () => {
    const { session } = await newAccount();
    const request = new Request("http://twiggy.test/api/x", { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${session}`, origin: "https://evil.example", host: "twiggy.test" } });
    expect(await authenticateRequest(request)).toBeUndefined();
  });
});
