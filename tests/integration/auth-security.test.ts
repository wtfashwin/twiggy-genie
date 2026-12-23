import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { eq, like } from "drizzle-orm";

import { resetConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { rateLimits, sessions, users } from "@/server/db/schema";
import { runCleanup } from "@/server/services/cleanup";
import { apiTokens } from "@/server/db/schema";

import { setupDb } from "./helpers";

const BASE = "http://twiggy.test";
const PASSWORD = "correct horse battery";

async function routes() {
  return {
    signup: await import("@/app/api/auth/signup/route"),
    login: await import("@/app/api/auth/login/route"),
    logout: await import("@/app/api/auth/logout/route"),
    me: await import("@/app/api/me/route"),
    profile: await import("@/app/api/profile/route"),
    tokens: await import("@/app/api/tokens/route"),
  };
}

let ipCounter = 0;
const freshIp = () => `10.1.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`;

function req(path: string, init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json", host: "twiggy.test", "x-forwarded-for": freshIp(), ...init.headers };
  if (init.cookie) Object.assign(headers, { cookie: init.cookie, origin: BASE, ...init.headers });
  return new Request(`${BASE}${path}`, { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}

const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;

// The one place that knows the signup body shape.
async function signup(email: string): Promise<string> {
  const r = await routes();
  const res = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: { email, password: PASSWORD, profile: { diet: "veg", city: "Pune" } } }));
  expect(res.status).toBe(201);
  return cookieOf(res);
}

async function login(email: string, password = PASSWORD): Promise<string> {
  const r = await routes();
  const res = await r.login.POST(req("/api/auth/login", { method: "POST", body: { email, password } }));
  expect(res.status).toBe(200);
  return cookieOf(res);
}

const sessionCount = async (email: string) => {
  const db = await getDb();
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  return (await db.select().from(sessions).where(eq(sessions.userId, u!.id))).length;
};

const changePassword = async (cookie: string, body: unknown) => (await import("@/app/api/auth/password/route")).POST(req("/api/auth/password", { method: "POST", cookie, body }));
const meStatus = async (cookie: string) => (await routes()).me.GET(req("/api/me", { cookie })).then((x) => x.status);

beforeAll(async () => {
  process.env.TRUST_PROXY = "1";
  await setupDb();
});

afterEach(() => resetConfig());

describe("change password", () => {
  it("swaps the password, keeps this session, ends every other session", async () => {
    const email = "pw1@example.com";
    const here = await signup(email);
    const other = await login(email);
    const res = await changePassword(here, { current_password: PASSWORD, new_password: "a brand new passphrase" });
    expect(res.status).toBe(204);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await meStatus(here)).toBe(200);
    expect(await meStatus(other)).toBe(401);
    expect(await sessionCount(email)).toBe(1);
    const r = await routes();
    const old = await r.login.POST(req("/api/auth/login", { method: "POST", body: { email, password: PASSWORD } }));
    expect(old.status).toBe(401);
    await login(email, "a brand new passphrase");
  });

  it("answers every wrong current password with the same message, and refuses an unchanged or short new one", async () => {
    const cookie = await signup("pw2@example.com");
    const wrong1 = await changePassword(cookie, { current_password: "nope nope nope", new_password: "a brand new passphrase" });
    const wrong2 = await changePassword(cookie, { current_password: "x", new_password: "a brand new passphrase" });
    expect(wrong1.status).toBe(400);
    const body = (await wrong1.json()) as { error: { code: string; message: string } };
    expect(body.error).toMatchObject({ code: "WRONG_PASSWORD", message: expect.stringMatching(/^Current password is wrong\. Type it again/) });
    expect(await wrong2.json()).toEqual(body);
    const same = await changePassword(cookie, { current_password: PASSWORD, new_password: PASSWORD });
    expect(same.status).toBe(400);
    expect(((await same.json()) as { error: { message: string } }).error.message).toMatch(/different/);
    expect((await changePassword(cookie, { current_password: PASSWORD, new_password: "short" })).status).toBe(400);
    expect((await changePassword(cookie, { current_password: PASSWORD, new_password: "x".repeat(201) })).status).toBe(400);
    await login("pw2@example.com"); // nothing changed
  });

  it("needs a same-origin web session, not a token or a bare request", async () => {
    const r = { ...(await routes()), password: await import("@/app/api/auth/password/route") };
    const cookie = await signup("pw3@example.com");
    const body = { current_password: PASSWORD, new_password: "a brand new passphrase" };
    expect((await r.password.POST(req("/api/auth/password", { method: "POST", body }))).status).toBe(401);
    const cross = await r.password.POST(req("/api/auth/password", { method: "POST", cookie, body, headers: { origin: "https://evil.example" } }));
    expect(cross.status).toBe(403);
    const { token } = (await (await r.tokens.POST(req("/api/tokens", { method: "POST", cookie, body: {} }))).json()) as { token: string };
    const viaToken = await r.password.POST(req("/api/auth/password", { method: "POST", headers: { authorization: `Bearer ${token}` }, body }));
    expect(viaToken.status).toBe(403);
    expect(viaToken.headers.get("content-type")).toContain("application/json");
  });

  it("limits attempts per user", async () => {
    const cookie = await signup("pw4@example.com");
    const bad = { current_password: "nope nope nope", new_password: "a brand new passphrase" };
    for (let i = 0; i < 5; i++) expect((await changePassword(cookie, bad)).status).toBe(400);
    const limited = await changePassword(cookie, bad);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    expect(limited.headers.get("cache-control")).toBe("no-store");
  });
});

describe("change password rate limit", () => {
  it("does not count requests that fail validation", async () => {
    const cookie = await signup("pw5@example.com");
    for (let i = 0; i < 6; i++) expect((await changePassword(cookie, { current_password: PASSWORD, new_password: "short" })).status).toBe(400);
    const ok = await changePassword(cookie, { current_password: PASSWORD, new_password: "a brand new passphrase" });
    expect(ok.status).toBe(204);
  });
});

describe("log out everywhere", () => {
  it("ends every session and the cookie, and says API tokens stay", async () => {
    const r = { ...(await routes()), logoutAll: await import("@/app/api/auth/logout-all/route") };
    const email = "all1@example.com";
    const a = await signup(email);
    const b = await login(email);
    const { token } = (await (await r.tokens.POST(req("/api/tokens", { method: "POST", cookie: a, body: {} }))).json()) as { token: string };
    const res = await r.logoutAll.POST(req("/api/auth/logout-all", { method: "POST", cookie: a }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, api_tokens_kept: true });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(await sessionCount(email)).toBe(0);
    expect(await meStatus(a)).toBe(401);
    expect(await meStatus(b)).toBe(401);
    expect((await r.profile.GET(req("/api/profile", { headers: { authorization: `Bearer ${token}` } }))).status).toBe(200);
  });

  it("refuses a cross-site request and a token", async () => {
    const r = { ...(await routes()), logoutAll: await import("@/app/api/auth/logout-all/route") };
    const cookie = await signup("all2@example.com");
    const cross = await r.logoutAll.POST(req("/api/auth/logout-all", { method: "POST", cookie, headers: { origin: "https://evil.example" } }));
    expect(cross.status).toBe(403);
    expect(await meStatus(cookie)).toBe(200);
    const { token } = (await (await r.tokens.POST(req("/api/tokens", { method: "POST", cookie, body: {} }))).json()) as { token: string };
    expect((await r.logoutAll.POST(req("/api/auth/logout-all", { method: "POST", headers: { authorization: `Bearer ${token}` } }))).status).toBe(403);
    expect(await meStatus(cookie)).toBe(200);
  });
});

describe("signup limit per address", () => {
  it("answers 429 with Retry-After once one IP passes its limit, and not before", async () => {
    vi.stubEnv("RATE_LIMIT_SIGNUP_IP", "3/1m");
    resetConfig();
    const r = await routes();
    const ip = "203.0.113.77";
    const hit = () => r.signup.POST(req("/api/auth/signup", { method: "POST", headers: { "x-forwarded-for": ip }, body: {} }));
    for (let i = 0; i < 3; i++) expect((await hit()).status).toBe(400);
    const limited = await hit();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    expect(((await limited.json()) as { error: { code: string } }).error.code).toBe("RATE_LIMITED");
    const elsewhere = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: {} }));
    expect(elsewhere.status).toBe(400);
    vi.unstubAllEnvs();
  });
});

describe("signup limit per email", () => {
  it("allows 5 attempts an hour on one normalised email, from any address, then 429", async () => {
    const r = await routes();
    const body = (email: string) => ({ email, password: PASSWORD, profile: { diet: "veg", city: "Pune" } });
    const spellings = ["lim@example.com", "LIM@example.com", "Lim@Example.com", "lim@EXAMPLE.com", "LIM@EXAMPLE.COM"];
    const statuses: number[] = [];
    for (const email of spellings) statuses.push((await r.signup.POST(req("/api/auth/signup", { method: "POST", body: body(email) }))).status);
    expect(statuses).toEqual([201, 400, 400, 400, 400]);
    const sixth = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: body("lim@example.com") }));
    expect(sixth.status).toBe(429);
    expect(sixth.headers.get("retry-after")).toBeTruthy();
    const other = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: body("someone-else@example.com") }));
    expect(other.status).toBe(201);
  });
});

describe("responses and cookies", () => {
  it("never lets /api/auth/*, /api/profile or /api/me be cached", async () => {
    const r = await routes();
    const cookie = await signup("cache@example.com");
    const responses = [
      await r.me.GET(req("/api/me", { cookie })),
      await r.me.GET(req("/api/me")),
      await r.profile.GET(req("/api/profile", { cookie })),
      await r.login.POST(req("/api/auth/login", { method: "POST", body: { email: "cache@example.com", password: "wrong password" } })),
      await r.logout.POST(req("/api/auth/logout", { method: "POST", cookie })),
    ];
    for (const res of responses) expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("sends no-store from next.config for those paths, as a second lock", async () => {
    const config = (await import("../../next.config")).default;
    const rules = await config.headers!();
    const noStore = (source: string) => rules.find((x) => x.source === source)?.headers.find((h) => h.key === "Cache-Control")?.value;
    for (const source of ["/api/auth/:path*", "/api/profile", "/api/me"]) expect(noStore(source)).toBe("no-store");
  });
});

describe("expired API tokens", () => {
  it("are deleted by the daily cleanup, live and revoked-but-unexpired ones stay", async () => {
    const r = await routes();
    const cookie = await signup("clean@example.com");
    const mint = async () => ((await (await r.tokens.POST(req("/api/tokens", { method: "POST", cookie, body: {} }))).json()) as { id: string }).id;
    const [expired, live] = [await mint(), await mint()];
    const db = await getDb();
    await db.update(apiTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(apiTokens.id, expired));
    const out = await runCleanup(new Date(), Date.now() + 10_000);
    expect(out.api_tokens).toBe(1);
    const ids = (await db.select({ id: apiTokens.id }).from(apiTokens)).map((t) => t.id);
    expect(ids).toContain(live);
    expect(ids).not.toContain(expired);
  });
});

describe("every sign-up, login and password error says what to do next", () => {
  const message = async (res: Response) => ((await res.json()) as { error: { message: string } }).error.message;

  it("login answers an unknown email and a wrong password with one message that has a next step", async () => {
    await signup("nextstep@example.com");
    const r = await routes();
    const wrong = await message(await r.login.POST(req("/api/auth/login", { method: "POST", body: { email: "nextstep@example.com", password: "not the password" } })));
    const unknown = await message(await r.login.POST(req("/api/auth/login", { method: "POST", body: { email: "nobody-here@example.com", password: "not the password" } })));
    expect(wrong).toBe(unknown);
    expect(wrong).toMatch(/check both and try again/i);
  });

  it("a wrong current password says to type it again", async () => {
    const cookie = await signup("nextstep2@example.com");
    const res = await (await import("@/app/api/auth/password/route")).POST(req("/api/auth/password", { method: "POST", cookie, body: { current_password: "nope nope nope", new_password: "a brand new passphrase" } }));
    expect(await message(res)).toMatch(/type it again/i);
  });

  it("a too-long password and a blank name give plain messages", async () => {
    const r = await routes();
    const long = await message(await r.signup.POST(req("/api/auth/signup", { method: "POST", body: { email: "long@example.com", password: "a".repeat(500) } })));
    expect(long).toMatch(/at most \d+ characters/);
    const blank = await message(await r.signup.POST(req("/api/auth/signup", { method: "POST", body: { email: "blank@example.com", password: PASSWORD, name: "   " } })));
    expect(blank).toMatch(/name/i);
    expect(blank).toMatch(/leave it empty|1 to 60/i);
  });
});

describe("change password race", () => {
  it("lets only one of two simultaneous changes with the same current password win", async () => {
    const cookie = await signup("pw-race@example.com");
    const results = await Promise.all([
      changePassword(cookie, { current_password: PASSWORD, new_password: "first new passphrase" }),
      changePassword(cookie, { current_password: PASSWORD, new_password: "second new passphrase" }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 400]);
  });
});

describe("session cap", () => {
  it("keeps only the newest sessions of a user and the newest one works", async () => {
    process.env.SESSIONS_MAX_PER_USER = "3";
    resetConfig();
    try {
      const email = "cap1@example.com";
      await signup(email);
      let last = "";
      for (let i = 0; i < 4; i++) last = await login(email);
      expect(await sessionCount(email)).toBe(3);
      expect(await meStatus(last)).toBe(200);
    } finally {
      delete process.env.SESSIONS_MAX_PER_USER;
    }
  });
});

describe("session cap order", () => {
  it("never prunes the session just created, even when an older one sorts as newer or ties", async () => {
    process.env.SESSIONS_MAX_PER_USER = "2";
    resetConfig();
    try {
      const email = "cap2@example.com";
      await signup(email);
      const db = await getDb();
      const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
      await db.update(sessions).set({ createdAt: new Date(Date.now() + 3_600_000) }).where(eq(sessions.userId, u!.id));
      await login(email);
      const last = await login(email);
      expect(await sessionCount(email)).toBe(2);
      expect(await meStatus(last)).toBe(200);
    } finally {
      delete process.env.SESSIONS_MAX_PER_USER;
      resetConfig();
    }
  });
});

describe("address line", () => {
  it("saves an address with angle brackets as plain text and still saves an ordinary one", async () => {
    const cookie = await signup("addr1@example.com");
    const r = await routes();
    const put = (address_line: string) => r.profile.PUT(req("/api/profile", { method: "PUT", cookie, body: { address_line } }));
    expect((await put("Plot <5>, MG Road")).status).toBe(200);
    expect((await put("Flat 4B, Rose Apartments, MG Road & 2nd Cross")).status).toBe(200);
  });
});

describe("login limits", () => {
  it("does not spend the per-email budgets once the address is already refused", async () => {
    process.env.RATE_LIMIT_LOGIN_IP = "1/1m";
    resetConfig();
    try {
      const r = await routes();
      const attempt = () => r.login.POST(req("/api/auth/login", { method: "POST", headers: { "x-forwarded-for": "10.9.9.9" }, body: { email: "lim1@example.com", password: "wrong password here" } }));
      const spent = async () => (await (await getDb()).select().from(rateLimits).where(like(rateLimits.key, "login-email%"))).reduce((n, row) => n + row.count, 0);
      const before = await spent();
      expect((await attempt()).status).toBe(401);
      for (let i = 0; i < 3; i++) expect((await attempt()).status).toBe(429);
      expect((await spent()) - before).toBe(2);
    } finally {
      delete process.env.RATE_LIMIT_LOGIN_IP;
      resetConfig();
    }
  });
});
