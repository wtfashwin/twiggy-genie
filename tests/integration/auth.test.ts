import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";

import { ALLERGENS, CITIES, DIETS, MAX_BUDGET_INR } from "@/core/constants";

import { getConfig, resetConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { apiTokens, users } from "@/server/db/schema";
import { sha256Hex } from "@/server/ids";

import { connect, evalTokenResponse, expectOk, mintToken, setupDb } from "./helpers";

const BASE = "http://twiggy.test";

async function routes() {
  return {
    signup: await import("@/app/api/auth/signup/route"),
    login: await import("@/app/api/auth/login/route"),
    logout: await import("@/app/api/auth/logout/route"),
    me: await import("@/app/api/me/route"),
    profile: await import("@/app/api/profile/route"),
    tokens: await import("@/app/api/tokens/route"),
    token: await import("@/app/api/tokens/[id]/route"),
    chat: await import("@/app/api/chat/route"),
    mcp: await import("@/app/mcp/route"),
  };
}

function req(path: string, init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json", host: "twiggy.test", ...init.headers };
  if (init.cookie) Object.assign(headers, { cookie: init.cookie, origin: BASE, ...init.headers });
  return new Request(`${BASE}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;

const signupBody = (email: string) => ({
  email,
  password: "correct horse battery",
  name: "Asha",
  profile: { diet: "veg", allergens: ["peanuts"], city: "Bangalore", budget: 500, location: { source: "search", lat: 12.9719, lng: 77.6412, label: "Indiranagar, Bengaluru" } as unknown },
});

const listTools = (token: string) =>
  req("/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
  });

beforeAll(async () => {
  process.env.TRUST_PROXY = "1"; // these tests pick the caller address with x-forwarded-for
  await setupDb();
});

afterEach(() => {
  delete process.env.EVAL_RUNNER_KEY;
  resetConfig();
});

describe("web auth", () => {
  it("signs up with a profile, sets an httpOnly session cookie, and serves /api/me", async () => {
    const r = await routes();
    const res = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("asha@example.com") }));
    expect(res.status).toBe(201);
    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toMatch(/^twiggy_session=ses_/);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    const [stored] = await (await getDb()).select({ hash: users.passwordHash }).from(users).where(eq(users.email, "asha@example.com"));
    expect(stored!.hash).toMatch(/^\$argon2id\$/);

    const me = await r.me.GET(req("/api/me", { cookie: cookieOf(res) }));
    expect(me.status).toBe(200);
    const body = (await me.json()) as { account: { email: string; isEval: boolean }; profile: { diet: string; allergens: string[]; city: string; budget_inr: number; deliver_to: { label: string } } };
    expect(body.account).toMatchObject({ email: "asha@example.com", isEval: false });
    expect(body.profile).toMatchObject({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget_inr: 500, deliver_to: { label: "Indiranagar, Bengaluru" } });
  });

  it("rejects duplicate emails, wrong passwords, and unknown localities", async () => {
    const r = await routes();
    expect((await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("dup@example.com") }))).status).toBe(201);
    expect((await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("DUP@example.com") }))).status).toBe(400);
    const bad = await r.login.POST(req("/api/auth/login", { method: "POST", body: { email: "dup@example.com", password: "wrong password" } }));
    expect(bad.status).toBe(401);
    const unknownUser = await r.login.POST(req("/api/auth/login", { method: "POST", body: { email: "nobody@example.com", password: "whatever123" } }));
    expect(unknownUser.status).toBe(401);
    expect(await unknownUser.json()).toEqual(await bad.json());
    const body = signupBody("loc@example.com");
    body.profile.location = { source: "gps", lat: 0, lng: 0 };
    const away = await r.signup.POST(req("/api/auth/signup", { method: "POST", body }));
    expect(away.status).toBe(422);
    expect(((await away.json()) as { error: { code: string } }).error.code).toBe("OUT_OF_DELIVERY_AREA");
  });

  it("logs in and out; a logged-out session no longer works", async () => {
    const r = await routes();
    await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("ravi@example.com") }));
    const login = await r.login.POST(req("/api/auth/login", { method: "POST", body: { email: " Ravi@Example.com ", password: "correct horse battery" } }));
    expect(login.status).toBe(200);
    const cookie = cookieOf(login);
    expect((await r.me.GET(req("/api/me", { cookie }))).status).toBe(200);
    const out = await r.logout.POST(req("/api/auth/logout", { method: "POST", cookie, headers: { origin: BASE } }));
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await r.me.GET(req("/api/me", { cookie }))).status).toBe(401);
  });

  it("ignores the session cookie on cross-site writes", async () => {
    const r = await routes();
    const cookie = cookieOf(await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("csrf@example.com") })));
    const update = { diet: "nonveg", allergens: [], city: "Mumbai" };
    const crossSite = await r.profile.PUT(req("/api/profile", { method: "PUT", cookie, body: update, headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" } }));
    expect(crossSite.status).toBe(403);
    const sameSite = await r.profile.PUT(req("/api/profile", { method: "PUT", cookie, body: update, headers: { origin: BASE, "sec-fetch-site": "same-origin" } }));
    expect(sameSite.status).toBe(200);
    expect(await sameSite.json()).toMatchObject({ diet: "nonveg", city: "Mumbai", deliver_to: { label: "Mumbai city centre" } });
  });

  it("a cross-site write with a cookie and a bad Bearer token is a 401, not a 403", async () => {
    const r = await routes();
    const cookie = cookieOf(await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("badbearer@example.com"), headers: { "x-forwarded-for": "192.0.2.60" } })));
    const res = await r.profile.PUT(req("/api/profile", { method: "PUT", cookie, body: { diet: "veg", allergens: [], city: "Mumbai" }, headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site", authorization: "Bearer twg_not_a_real_token" } }));
    expect(res.status).toBe(401);
  });

  it("auth bodies refuse unknown keys with INVALID_INPUT", async () => {
    const r = await routes();
    const signup = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: { ...signupBody("strict@example.com"), bogus: 1 }, headers: { "x-forwarded-for": "192.0.2.61" } }));
    expect(signup.status).toBe(400);
    expect(((await signup.json()) as { error: { code: string } }).error.code).toBe("INVALID_INPUT");
    const login = await r.login.POST(req("/api/auth/login", { method: "POST", body: { email: "a@example.com", password: "x", bogus: 1 } }));
    expect(login.status).toBe(400);
    const cookie = cookieOf(await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("strict2@example.com"), headers: { "x-forwarded-for": "192.0.2.62" } })));
    const created = await r.tokens.POST(req("/api/tokens", { method: "POST", cookie, body: { label: "x", bogus: 1 } }));
    expect(created.status).toBe(400);
  });

  it("the password change body refuses unknown keys with INVALID_INPUT", async () => {
    const r = await routes();
    const cookie = cookieOf(await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("strict4@example.com"), headers: { "x-forwarded-for": "192.0.2.64" } })));
    const password = await import("@/app/api/auth/password/route");
    // A valid change apart from the extra key, so only the strict body can refuse it.
    const res = await password.POST(req("/api/auth/password", { method: "POST", cookie, body: { current_password: "correct horse battery", new_password: "a brand new passphrase", bogus: 1 } }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("INVALID_INPUT");
  });

  it("the profile body refuses unknown keys with INVALID_INPUT", async () => {
    const r = await routes();
    const cookie = cookieOf(await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("strict3@example.com"), headers: { "x-forwarded-for": "192.0.2.63" } })));
    const res = await r.profile.PUT(req("/api/profile", { method: "PUT", cookie, body: { diet: "veg", allergens: [], city: "Mumbai", bogus: 1 } }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("INVALID_INPUT");
  });

  it("creates MCP tokens that work on /mcp until revoked", async () => {
    const r = await routes();
    const cookie = cookieOf(await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("tok@example.com") })));
    const created = await r.tokens.POST(req("/api/tokens", { method: "POST", cookie, body: { label: "Claude Desktop" } }));
    expect(created.status).toBe(201);
    const { id, token } = (await created.json()) as { id: string; token: string };
    expect(token).toMatch(/^twg_/);
    const [row] = await (await getDb()).select().from(apiTokens).where(eq(apiTokens.id, id));
    expect(row!.tokenHash).toBe(sha256Hex(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect((await r.mcp.POST(listTools(token))).status).toBe(200);
    const list = (await (await r.tokens.GET(req("/api/tokens", { cookie }))).json()) as { tokens: { id: string; prefix: string }[]; revoke_takes_effect_within_seconds: number };
    expect(list.revoke_takes_effect_within_seconds).toBe(getConfig().tokenCache.ttlMs / 1000);
    expect(list.tokens.map((t) => t.id)).toContain(id);
    expect(JSON.stringify(list)).not.toContain(token);
    const del = await r.token.DELETE(req(`/api/tokens/${id}`, { method: "DELETE", cookie }), { params: Promise.resolve({ id }) });
    expect(del.status).toBe(200);
    expect((await r.mcp.POST(listTools(token))).status).toBe(401);
  });

  it("refuses token management and profile edits made with an API token, but lets it read the profile", async () => {
    const r = await routes();
    const cookie = cookieOf(await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("bearer@example.com") })));
    const { id, token } = (await (await r.tokens.POST(req("/api/tokens", { method: "POST", cookie, body: {} }))).json()) as { id: string; token: string };
    const headers = { authorization: `Bearer ${token}` };
    const refused = await Promise.all([
      r.tokens.GET(req("/api/tokens", { headers })),
      r.tokens.POST(req("/api/tokens", { method: "POST", headers, body: {} })),
      r.token.DELETE(req(`/api/tokens/${id}`, { method: "DELETE", headers }), { params: Promise.resolve({ id }) }),
      r.profile.PUT(req("/api/profile", { method: "PUT", headers, body: {} })),
    ]);
    expect(refused.map((res) => res.status)).toEqual([403, 403, 403, 403]);
    expect((await r.profile.GET(req("/api/profile", { headers }))).status).toBe(200);
  });
});

describe("the grader token", () => {
  const cases = DIETS.flatMap((diet) => CITIES.map((city) => ({ diet, city })));

  it.each(cases)("hands the MCP profile tool the $diet diet in $city exactly as minted", async ({ diet, city }) => {
    const allergens = [...ALLERGENS].slice(0, 2);
    const client = await connect(await mintToken({ diet, allergens, city, budget: 500 }));
    try {
      const profile = await expectOk<{ diet: string; allergens: string[]; city: string; budget_inr?: number }>(client, "get_profile");
      expect({ diet: profile.diet, allergens: profile.allergens, city: profile.city, budget: profile.budget_inr }).toEqual({ diet, allergens, city, budget: 500 });
    } finally {
      await client.close();
    }
  });
});

describe("auth input and abuse limits", () => {
  const budgetOf = async (budget: unknown) => {
    const res = await evalTokenResponse({ diet: "veg", city: "Pune", budget });
    expect(res.status).toBe(200);
    const { token } = (await res.json()) as { token: string };
    const { GET } = await import("@/app/api/profile/route");
    const profile = (await (await GET(req("/api/profile", { headers: { authorization: `Bearer ${token}` } }))).json()) as { budget_inr?: number; allergens: string[]; city: string };
    return profile;
  };

  it("normalises budgets: clamps huge, rounds first, zero and negative mean none", async () => {
    expect((await budgetOf(1e300)).budget_inr).toBe(MAX_BUDGET_INR);
    expect((await budgetOf(99999999999)).budget_inr).toBe(MAX_BUDGET_INR);
    expect((await budgetOf("450.6")).budget_inr).toBe(451);
    expect((await budgetOf(0.4)).budget_inr).toBeUndefined();
    expect((await budgetOf(-5)).budget_inr).toBeUndefined();
    expect((await evalTokenResponse({ diet: "veg", city: "Pune", budget: "lots" })).status).toBe(400);
  });

  it("accepts allergens as string or null, and a missing city", async () => {
    expect((await budgetOf(100)).allergens).toEqual([]);
    const str = await evalTokenResponse({ diet: "veg", city: "Pune", allergens: "peanut, milk" });
    expect(str.status).toBe(200);
    expect((await evalTokenResponse({ diet: "veg", city: "Pune", allergens: null })).status).toBe(200);
    const noCity = await evalTokenResponse({ diet: "veg" });
    expect(noCity.status).toBe(200);
    const { token } = (await noCity.json()) as { token: string };
    const { GET } = await import("@/app/api/profile/route");
    const p = (await (await GET(req("/api/profile", { headers: { authorization: `Bearer ${token}` } }))).json()) as { city: string };
    expect(p.city).toBe("Bengaluru");
    expect((await evalTokenResponse({ allergens: [] })).status).toBe(400);
    expect((await evalTokenResponse({ diet: "veg", city: null, allergens: ["peanut", null] })).status).toBe(200);
  });

  it("turns a concurrent duplicate signup into the duplicate-email error", async () => {
    const r = await routes();
    const post = () => r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("race@example.com"), headers: { "x-forwarded-for": "192.0.2.50" } }));
    const statuses = (await Promise.all([post(), post()])).map((x) => x.status).sort();
    expect(statuses).toEqual([201, 400]);
  });

  it("checks origin on logout and on cookie writes with no origin headers", async () => {
    const r = await routes();
    const cookie = cookieOf(await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("origin@example.com"), headers: { "x-forwarded-for": "192.0.2.51" } })));
    const cross = await r.logout.POST(req("/api/auth/logout", { method: "POST", cookie, headers: { origin: "https://evil.example" } }));
    expect(cross.status).toBe(403);
    expect((await r.me.GET(req("/api/me", { cookie }))).status).toBe(200);
    const bare = await r.profile.PUT(req("/api/profile", { method: "PUT", cookie, body: { diet: "veg", city: "Pune" }, headers: { origin: "" } }));
    expect(bare.status).toBe(403);
    const spoofed = await r.profile.PUT(req("/api/profile", { method: "PUT", cookie, body: { diet: "veg", city: "Pune" }, headers: { origin: "https://evil.example", "x-forwarded-host": "evil.example" } }));
    expect(spoofed.status).toBe(403);
  });

  it("refuses a cross-site login or signup but keeps plain script and same-site requests working", async () => {
    const r = await routes();
    const cross = { origin: "https://evil.example", "sec-fetch-site": "cross-site", "x-forwarded-for": "192.0.2.52" };
    expect((await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("othersite@example.com"), headers: cross }))).status).toBe(403);
    expect((await r.login.POST(req("/api/auth/login", { method: "POST", body: { email: "othersite@example.com", password: "correct horse battery" }, headers: cross }))).status).toBe(403);
    const same = { origin: BASE, "sec-fetch-site": "same-origin", "x-forwarded-for": "192.0.2.53" };
    const made = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("othersite@example.com"), headers: same }));
    expect(made.status).toBe(201);
    expect((await r.login.POST(req("/api/auth/login", { method: "POST", body: { email: "othersite@example.com", password: "correct horse battery" }, headers: same }))).status).toBe(200);
    const bare = { "x-forwarded-for": "192.0.2.54" };
    expect((await r.login.POST(req("/api/auth/login", { method: "POST", body: { email: "othersite@example.com", password: "correct horse battery" }, headers: bare }))).status).toBe(200);
  });

  it("does not let one client lock out another user's login, and bounds the key", async () => {
    const r = await routes();
    const attempt = (ip: string, email = "victim@example.com") =>
      r.login.POST(req("/api/auth/login", { method: "POST", body: { email, password: "wrong password" }, headers: { "x-forwarded-for": ip } }));
    for (let i = 0; i < 12; i++) await attempt("198.51.100.1");
    expect((await attempt("198.51.100.1")).status).toBe(429);
    expect((await attempt("198.51.100.2")).status).toBe(401);
    const rows = (await (await getDb()).execute(`select key from rate_limits where key like 'login-email%'`)) as unknown as { rows: { key: string }[] };
    expect(rows.rows.length).toBeGreaterThan(0);
    for (const row of rows.rows) expect(row.key.length).toBeLessThan(50);
  });
});

describe("chat access", () => {
  it("requires a signed-in user, and keeps public test tokens off the LLM without the eval key", async () => {
    const r = await routes();
    const body = { messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }] };
    expect((await r.chat.POST(req("/api/chat", { method: "POST", body }))).status).toBe(401);
    process.env.EVAL_RUNNER_KEY = "k".repeat(32);
    resetConfig();
    const token = await mintToken({ diet: "veg", city: "Pune" });
    const denied = await r.chat.POST(req("/api/chat", { method: "POST", body, headers: { authorization: `Bearer ${token}` } }));
    expect(denied.status).toBe(403);
    const wrongKey = await r.chat.POST(req("/api/chat", { method: "POST", body, headers: { authorization: `Bearer ${token}`, "x-eval-key": "x".repeat(32) } }));
    expect(wrongKey.status).toBe(403);
  });

  it("holds the token cap when requests arrive together", async () => {
    process.env.API_TOKENS_MAX_ACTIVE = "2";
    resetConfig();
    try {
      const r = await routes();
      const cookie = cookieOf(await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("tokrace@example.com") })));
      const results = await Promise.all(Array.from({ length: 6 }, () => r.tokens.POST(req("/api/tokens", { method: "POST", cookie, body: {} }))));
      expect(results.filter((x) => x.status === 201)).toHaveLength(2);
    } finally {
      delete process.env.API_TOKENS_MAX_ACTIVE;
      resetConfig();
    }
  });

  it("caps active MCP tokens per user, frees a slot on revoke, and lists only live tokens", async () => {
    process.env.API_TOKENS_MAX_ACTIVE = "2";
    resetConfig();
    try {
      const r = await routes();
      const cookie = cookieOf(await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("tokcap@example.com") })));
      const make = () => r.tokens.POST(req("/api/tokens", { method: "POST", cookie, body: {} }));
      const first = (await (await make()).json()) as { id: string };
      expect((await make()).status).toBe(201);
      const refused = await make();
      expect(refused.status).toBe(400);
      await r.token.DELETE(req(`/api/tokens/${first.id}`, { method: "DELETE", cookie }), { params: Promise.resolve({ id: first.id }) });
      expect((await make()).status).toBe(201);
      const list = (await (await r.tokens.GET(req("/api/tokens", { cookie }))).json()) as { tokens: { id: string }[] };
      expect(list.tokens).toHaveLength(2);
      expect(list.tokens.map((t) => t.id)).not.toContain(first.id);
      const db = await getDb();
      await db.update(apiTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(apiTokens.id, list.tokens[0]!.id));
      const live = (await (await r.tokens.GET(req("/api/tokens", { cookie }))).json()) as { tokens: { id: string }[] };
      expect(live.tokens.map((t) => t.id)).toEqual([list.tokens[1]!.id]);
    } finally {
      delete process.env.API_TOKENS_MAX_ACTIVE;
      resetConfig();
    }
  });
});
