import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { resetConfig } from "@/server/config";
import { setBotChecker } from "@/server/services/bot-check";

import { setupDb } from "./helpers";

const BASE = "http://twiggy.test";
let n = 0;

function post(path: string, body: unknown): Request {
  return new Request(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", host: "twiggy.test", "x-forwarded-for": `10.8.0.${++n}` },
    body: JSON.stringify(body),
  });
}

const account = () => ({ email: `bot${++n}@gmail.com`, password: "correct horse battery", profile: { diet: "veg", city: "Pune" } });
const signup = async (body: unknown) => (await import("@/app/api/auth/signup/route")).POST(post("/api/auth/signup", body));
const login = async (body: unknown) => (await import("@/app/api/auth/login/route")).POST(post("/api/auth/login", body));

beforeAll(async () => {
  process.env.TRUST_PROXY = "1";
  await setupDb();
});

afterEach(() => {
  setBotChecker();
  delete process.env.BOT_CHECK;
  delete process.env.VERCEL;
  resetConfig();
});

const turnOn = () => {
  process.env.BOT_CHECK = "on";
  resetConfig();
};

describe("bot check on sign-up and login", () => {
  it("refuses a bot on sign-up and on login with 403 BOT_DETECTED, before any rate limit", async () => {
    turnOn();
    const check = vi.fn(async () => ({ isBot: true }));
    setBotChecker(check);
    const a = account();
    for (const res of [await signup(a), await login({ email: a.email, password: a.password })]) {
      expect(res.status).toBe(403);
      expect((await res.json()).error.code).toBe("BOT_DETECTED");
    }
    // Refused before the rate limit, so no sign-up happened and no budget was spent.
    setBotChecker(async () => ({ isBot: false }));
    expect((await signup(a)).status).toBe(201);
  });

  it("lets a person sign up and log in", async () => {
    turnOn();
    const check = vi.fn(async () => ({ isBot: false }));
    setBotChecker(check);
    const a = account();
    expect((await signup(a)).status).toBe(201);
    expect((await login({ email: a.email, password: a.password })).status).toBe(200);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("never calls the checker when off, or in auto without VERCEL", async () => {
    const check = vi.fn(async () => ({ isBot: true }));
    setBotChecker(check);
    process.env.BOT_CHECK = "off";
    process.env.VERCEL = "1";
    process.env.DATABASE_URL ??= "postgres://u:p@h/db";
    resetConfig();
    expect((await signup(account())).status).toBe(201);
    delete process.env.BOT_CHECK;
    delete process.env.VERCEL;
    resetConfig();
    expect((await signup(account())).status).toBe(201);
    expect(check).not.toHaveBeenCalled();
  });

  it("lets the request through when BotID is unreachable", async () => {
    turnOn();
    setBotChecker(async () => {
      throw new Error("down");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await signup(account())).status).toBe(201);
    // An outage must leave a trace, with the reason only (no secrets).
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("bot check failed"), "down");
    warn.mockRestore();
  });

  it("auto with VERCEL=1 reaches the checker through the routes", async () => {
    process.env.VERCEL = "1";
    resetConfig();
    setBotChecker(async () => ({ isBot: true }));
    const a = account();
    expect((await signup(a)).status).toBe(403);
    expect((await login({ email: a.email, password: a.password })).status).toBe(403);
  });

  it("is never called from the MCP route", async () => {
    const tokenRoute = await import("@/app/api/eval/token/route");
    const issued = await (await tokenRoute.POST(post("/api/eval/token", { diet: "veg", allergens: [], city: "Pune", budget: 500 }))).json();
    turnOn();
    const check = vi.fn(async () => ({ isBot: true }));
    setBotChecker(check);
    const mcp = await import("@/app/mcp/route");
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } };
    const res = await mcp.POST(
      new Request(`${BASE}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${issued.token}`, host: "twiggy.test" },
        body: JSON.stringify(init),
      }),
    );
    expect(res.status).toBe(200);
    expect(check).not.toHaveBeenCalled();
  });

  it("is never called from the eval token route", async () => {
    turnOn();
    const check = vi.fn(async () => ({ isBot: true }));
    setBotChecker(check);
    const route = await import("@/app/api/eval/token/route");
    const res = await route.POST(post("/api/eval/token", { diet: "veg", allergens: [], city: "Pune", budget: 500 }));
    expect(res.status).toBe(200);
    expect(check).not.toHaveBeenCalled();
  });

  it("is never imported by the MCP, token, health or cron routes", async () => {
    const { readFileSync, readdirSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
    const users = walk("src").filter((f) => /bot-check|botid/.test(readFileSync(f, "utf8")) && !f.endsWith("bot-check.ts"));
    expect(users.sort()).toEqual(["src/app/api/auth/login/route.ts", "src/app/api/auth/signup/route.ts", "src/instrumentation-client.ts"].sort());
  });
});
