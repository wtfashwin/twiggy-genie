import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";

import { resetConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { apiTokens, users } from "@/server/db/schema";
import { sha256Hex } from "@/server/ids";

import { mintToken, setupDb } from "./helpers";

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
  if (init.cookie) headers.cookie = init.cookie;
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
  profile: { diet: "veg", allergens: ["peanuts"], city: "Bangalore", budget: 500, locality: "blr-indiranagar" },
});

const listTools = (token: string) =>
  req("/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
  });

beforeAll(async () => {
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
    body.profile.locality = "mars-base";
    expect((await r.signup.POST(req("/api/auth/signup", { method: "POST", body }))).status).toBe(400);
  });

  it("logs in and out; a logged-out session no longer works", async () => {
    const r = await routes();
    await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("ravi@example.com") }));
    const login = await r.login.POST(req("/api/auth/login", { method: "POST", body: { email: " Ravi@Example.com ", password: "correct horse battery" } }));
    expect(login.status).toBe(200);
    const cookie = cookieOf(login);
    expect((await r.me.GET(req("/api/me", { cookie }))).status).toBe(200);
    const out = await r.logout.POST(req("/api/auth/logout", { method: "POST", cookie }));
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await r.me.GET(req("/api/me", { cookie }))).status).toBe(401);
  });

  it("ignores the session cookie on cross-site writes", async () => {
    const r = await routes();
    const cookie = cookieOf(await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("csrf@example.com") })));
    const update = { diet: "nonveg", allergens: [], city: "Mumbai" };
    const crossSite = await r.profile.PUT(req("/api/profile", { method: "PUT", cookie, body: update, headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" } }));
    expect(crossSite.status).toBe(401);
    const sameSite = await r.profile.PUT(req("/api/profile", { method: "PUT", cookie, body: update, headers: { origin: BASE, "sec-fetch-site": "same-origin" } }));
    expect(sameSite.status).toBe(200);
    expect(await sameSite.json()).toMatchObject({ diet: "nonveg", city: "Mumbai", deliver_to: { label: "Mumbai city centre" } });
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
    const list = (await (await r.tokens.GET(req("/api/tokens", { cookie }))).json()) as { tokens: { id: string; prefix: string }[] };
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
});
