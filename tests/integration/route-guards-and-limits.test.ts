import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { CITIES } from "@/core/constants";
import { MAX_ASSISTANT_MESSAGE_CHARS } from "@/server/agent/policy";
import { getConfig, resetConfig } from "@/server/config";
import { getDb, setDb } from "@/server/db/client";
import { groupOrders, soldOutDishes } from "@/server/db/schema";
import { getCatalogue } from "@/server/services/catalogue";
import { hitRateLimit } from "@/server/services/telemetry";
import { startGroup } from "@/server/services/groups";
import { verifyApiToken } from "@/server/services/tokens";

import { person, req, rest, type Person } from "./group-helpers";
import { setupDb } from "./helpers";

const genieTurn = vi.hoisted(() => vi.fn(async () => new ReadableStream({ start: (c) => c.close() })));
vi.mock("@/server/agent/genie", () => ({ genieTurn }));

const [city] = CITIES;
const ONE_PER_HOUR = "1/1h";
const LIMIT_VARS = ["RATE_LIMIT_ADMIN_IP", "RATE_LIMIT_LOGOUT_ALL_USER", "RATE_LIMIT_EVAL_TOKEN_IP", "RATE_LIMIT_SEARCH_INDEX_USER", "RATE_LIMIT_CHAT_USER", "RATE_LIMIT_CHAT_GLOBAL", "ADMIN_KEY", "CRON_SECRET"];

beforeAll(async () => {
  await setupDb();
});

afterEach(() => {
  for (const name of LIMIT_VARS) delete process.env[name];
  resetConfig();
  vi.restoreAllMocks();
});

function configure(vars: Record<string, string>): void {
  Object.assign(process.env, vars);
  resetConfig();
}

async function pickDish(city: string) {
  const cat = await getCatalogue();
  return [...cat.dishes.values()].find((d) => {
    const r = cat.restaurants.get(d.restaurantId)!;
    return r.city === city && r.isOpen && d.vegType === "veg";
  })!;
}

describe("admin stock route", () => {
  it("refuses a wrong or missing admin key, then rate-limits further guesses", async () => {
    const adminKey = "k".repeat(24);
    configure({ ADMIN_KEY: adminKey, RATE_LIMIT_ADMIN_IP: ONE_PER_HOUR });
    const { POST } = await import("@/app/api/admin/stock/route");
    const dish = await pickDish(city);
    const call = (headers: Record<string, string> = {}) =>
      POST(new Request("http://twiggy.test/api/admin/stock", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ dish_id: dish.id, sold_out: true }) }));
    const wrong = await call();
    expect(wrong.status).toBe(403);
    expect(((await wrong.json()) as { error: { code: string } }).error.code).toBe("FORBIDDEN");
    const limited = await call({ "x-admin-key": "z".repeat(adminKey.length) });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    const db = await getDb();
    expect(await db.select().from(soldOutDishes).where(eq(soldOutDishes.dishId, dish.id))).toEqual([]);
  });
});

describe("session routes", () => {
  it("logout-all refuses a user over the limit and leaves their session alone", async () => {
    configure({ RATE_LIMIT_LOGOUT_ALL_USER: ONE_PER_HOUR });
    const user = await person("Limiter", { diet: "veg" });
    const { userId } = (await verifyApiToken(user.token))!;
    // Ending a user's sessions ends the way to call again, so the limit is reached by earlier attempts.
    await hitRateLimit(`logout-all:${userId}`, getConfig().rateLimits.logoutAllUser);
    const { POST } = await import("@/app/api/auth/logout-all/route");
    const refused = await POST(req("/api/auth/logout-all", { method: "POST", cookie: user.cookie }));
    expect(refused.status).toBe(429);
    expect(refused.headers.get("set-cookie")).toBeNull();
    const me = await import("@/app/api/me/route");
    expect((await me.GET(req("/api/me", { cookie: user.cookie }))).status).toBe(200);
    const only = await person("Leaver", { diet: "veg" });
    const done = await POST(req("/api/auth/logout-all", { method: "POST", cookie: only.cookie }));
    expect(done.status).toBe(200);
    expect((await me.GET(req("/api/me", { cookie: only.cookie }))).status).toBe(401);
  });

  it("deletes a cart line through the DELETE route", async () => {
    const user = await person("Cartman", { diet: "veg", city });
    const dish = await pickDish(city);
    const added = await rest<{ item_count: number }>(user, "/api/cart/items", "POST", { dish_id: dish.id, quantity: 1 });
    expect(added.status).toBe(200);
    const { DELETE } = await import("@/app/api/cart/items/[dishId]/route");
    const res = await DELETE(req(`/api/cart/items/${dish.id}`, { method: "DELETE", cookie: user.cookie }), { params: Promise.resolve({ dishId: dish.id }) });
    expect(res.status).toBe(200);
    const cart = await rest<{ item_count: number }>(user, "/api/cart");
    expect(cart.body.item_count).toBe(0);
  });

  it("refuses to revoke a token that is not this user's", async () => {
    const user = await person("Revoker", { diet: "veg" });
    const { DELETE } = await import("@/app/api/tokens/[id]/route");
    const res = await DELETE(req("/api/tokens/nope", { method: "DELETE", cookie: user.cookie }), { params: Promise.resolve({ id: "nope" }) });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("NOT_FOUND");
  });

  it("search index answers a signed-in user, then limits them", async () => {
    configure({ RATE_LIMIT_SEARCH_INDEX_USER: ONE_PER_HOUR });
    const user = await person("Typeahead", { diet: "nonveg" });
    const { GET } = await import("@/app/api/search/index/route");
    const ok = await GET(req("/api/search/index", { cookie: user.cookie }));
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { entries: unknown[] }).entries.length).toBeGreaterThan(0);
    const limited = await GET(req("/api/search/index", { cookie: user.cookie }));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  });

  it("share with revoke_only turns the link off and hands out no new one", async () => {
    const host = await person("Hostess", { diet: "veg" });
    const { userId } = (await verifyApiToken(host.token))!;
    const { view } = await startGroup(userId);
    const linkOf = async () => (await (await getDb()).select({ tokenHash: groupOrders.tokenHash }).from(groupOrders).where(eq(groupOrders.hostId, userId)))[0]?.tokenHash;
    expect(view.link_active).toBe(true);
    expect(await linkOf()).toBeTruthy();
    const res = await rest<{ group: { group_id: string; link_active: boolean }; share_url?: string }>(host, "/api/groups/share", "POST", { revoke_only: true });
    expect(res.status).toBe(200);
    expect(res.body.group.group_id).toBe(view.group_id);
    expect(res.body.share_url).toBeUndefined();
    expect(res.body.group.link_active).toBe(false);
    expect(await linkOf()).toBeNull();
  });
});

describe("eval token route", () => {
  it("limits how many test tokens one address can mint", async () => {
    configure({ RATE_LIMIT_EVAL_TOKEN_IP: ONE_PER_HOUR });
    const { evalTokenResponse } = await import("./helpers");
    expect((await evalTokenResponse({ diet: "veg", city })).status).toBe(200);
    const limited = await evalTokenResponse({ diet: "veg", city });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  });
});

describe("cleanup cron route", () => {
  it("answers 401 when a secret is configured but the header is missing", async () => {
    configure({ CRON_SECRET: "s".repeat(32) });
    const { GET } = await import("@/app/api/cron/cleanup/route");
    expect((await GET(new Request("http://twiggy.test/api/cron/cleanup"))).status).toBe(401);
  });

  it("turns a failing cleanup into an error response", async () => {
    const secret = "s".repeat(32);
    configure({ CRON_SECRET: secret });
    const cleanup = await import("@/server/services/cleanup");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(cleanup, "runCleanup").mockRejectedValue(new Error("database is down"));
    const { GET } = await import("@/app/api/cron/cleanup/route");
    const res = await GET(new Request("http://twiggy.test/api/cron/cleanup", { headers: { authorization: `Bearer ${secret}` } }));
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("INTERNAL");
  });
});

describe("health route", () => {
  it("reports the loaded catalogue when the database answers", async () => {
    const { GET } = await import("@/app/api/health/route");
    const res = await GET();
    const cat = await getCatalogue();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", restaurants: cat.restaurants.size, dishes: cat.dishes.size });
  });

  it("answers 503 when the database does not", async () => {
    const real = await getDb();
    setDb({ execute: () => Promise.reject(new Error("connection refused")) } as never);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { GET } = await import("@/app/api/health/route");
      const res = await GET();
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ status: "error" });
    } finally {
      setDb(real);
    }
  });
});

describe("chat route limits", () => {
  const messages = (role: "user" | "assistant", text: string) => [{ id: "m", role, parts: [{ type: "text", text }] }];
  const send = (who: Person, body: unknown) => import("@/app/api/chat/route").then(({ POST }) => POST(req("/api/chat", { method: "POST", cookie: who.cookie, body })));

  it("caps an assistant message at its own, larger limit", async () => {
    const who = await person("Chatty", { diet: "veg" });
    const res = await send(who, { messages: messages("assistant", "x".repeat(MAX_ASSISTANT_MESSAGE_CHARS + 1)) });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain(String(MAX_ASSISTANT_MESSAGE_CHARS));
  });

  it("limits everyone together, then one user alone", async () => {
    configure({ RATE_LIMIT_CHAT_USER: "100/1h", RATE_LIMIT_CHAT_GLOBAL: ONE_PER_HOUR });
    const who = await person("Listener", { diet: "veg" });
    expect((await send(who, { messages: messages("user", "hi") })).status).toBe(200);
    const global = await send(who, { messages: messages("user", "hi") });
    expect(global.status).toBe(429);

    configure({ RATE_LIMIT_CHAT_USER: ONE_PER_HOUR, RATE_LIMIT_CHAT_GLOBAL: "100/1h" });
    const talker = await person("Talker", { diet: "veg" });
    expect((await send(talker, { messages: messages("user", "hi") })).status).toBe(200);
    const perUser = await send(talker, { messages: messages("user", "hi") });
    expect(perUser.status).toBe(429);
    expect(((await perUser.json()) as { error: { message: string } }).error.message).not.toBe(((await global.json()) as { error: { message: string } }).error.message);
  });

  it("counts only text parts toward the length limit", async () => {
    const who = await person("Pictures", { diet: "veg" });
    const parts = [{ type: "step-start" }, { type: "text", text: "hi" }];
    const res = await send(who, { messages: [{ id: "m", role: "user", parts }] });
    expect(res.status).toBe(200);
  });
});
