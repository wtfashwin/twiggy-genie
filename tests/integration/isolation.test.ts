import type { Client } from "@modelcontextprotocol/client";
import { beforeAll, describe, expect, it } from "vitest";

import type { CartView, OrderView, PlaceResult, Preview } from "@/core/schemas";
import { getCatalogue } from "@/server/services/catalogue";

import { call, connect, expectError, expectOk, setupDb } from "./helpers";

const BASE = "http://twiggy.test";
let ipCounter = 0;

function req(path: string, init: { method?: string; body?: unknown; cookie?: string; token?: string } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json", host: "twiggy.test", "x-forwarded-for": `10.2.0.${++ipCounter}` };
  if (init.cookie) Object.assign(headers, { cookie: init.cookie, origin: BASE });
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  return new Request(`${BASE}${path}`, { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}

interface Person {
  cookie: string;
  token: string;
  mcp: Client;
  email: string;
}

async function person(email: string, city: string): Promise<Person> {
  const signup = await import("@/app/api/auth/signup/route");
  const tokens = await import("@/app/api/tokens/route");
  const res = await signup.POST(req("/api/auth/signup", { method: "POST", body: { email, password: "correct horse battery", profile: { diet: "nonveg", city } } }));
  expect(res.status).toBe(201);
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  const { token } = (await (await tokens.POST(req("/api/tokens", { method: "POST", cookie, body: {} }))).json()) as { token: string };
  return { cookie, token, email, mcp: await connect(token) };
}

let dishId: string;
let alice: Person;
let bob: Person;
let orderId: string;

beforeAll(async () => {
  process.env.TRUST_PROXY = "1";
  await setupDb();
  const cat = await getCatalogue();
  dishId = [...cat.dishes.values()]
    .filter((d) => {
      const r = cat.restaurants.get(d.restaurantId)!;
      return r.city === "Pune" && r.isOpen;
    })
    .sort((a, b) => a.priceInr - b.priceInr || a.id.localeCompare(b.id))[0]!.id;
  alice = await person("alice@example.com", "Pune");
  bob = await person("bob@example.com", "Pune");
  await expectOk(alice.mcp, "add_to_cart", { dish_id: dishId });
  const preview = await expectOk<Preview>(alice.mcp, "preview_order");
  orderId = (await expectOk<PlaceResult>(alice.mcp, "place_order", { confirmation_id: preview.confirmation_id })).order_id;
  await expectOk(alice.mcp, "add_to_cart", { dish_id: dishId }); // a second, still-open cart
});

describe("user B never sees or changes user A", () => {
  it("over REST: profile, cart, orders", async () => {
    const profile = await import("@/app/api/profile/route");
    const cart = await import("@/app/api/cart/route");
    const orders = await import("@/app/api/orders/route");
    const order = await import("@/app/api/orders/[id]/route");
    const ctx = { params: Promise.resolve({ id: orderId }) };

    const before = await (await profile.GET(req("/api/profile", { cookie: alice.cookie }))).json();
    const edit = await profile.PUT(req("/api/profile", { method: "PUT", cookie: bob.cookie, body: { diet: "veg", allergens: ["dairy"], city: "Mumbai" } }));
    expect(edit.status).toBe(200);
    expect(await (await profile.GET(req("/api/profile", { cookie: alice.cookie }))).json()).toEqual(before);
    expect(await (await profile.GET(req("/api/profile", { token: alice.token }))).json()).toEqual(before);
    expect(await (await profile.GET(req("/api/profile", { cookie: bob.cookie }))).json()).toMatchObject({ diet: "veg", city: "Mumbai" });
    // Usuals come from past orders: Alice has one, Bob must not inherit it.
    expect(((await (await profile.GET(req("/api/profile", { cookie: alice.cookie }))).json()) as { usuals: unknown[] }).usuals).toHaveLength(1);
    expect(((await (await profile.GET(req("/api/profile", { cookie: bob.cookie }))).json()) as { usuals: unknown[] }).usuals).toEqual([]);

    expect(((await (await cart.GET(req("/api/cart", { cookie: bob.cookie }))).json()) as CartView).items).toEqual([]);
    expect(((await (await cart.GET(req("/api/cart", { cookie: alice.cookie }))).json()) as CartView).items).toHaveLength(1);
    expect(((await (await orders.GET(req("/api/orders", { token: bob.token }))).json()) as { orders: unknown[] }).orders).toEqual([]);

    for (const who of [{ cookie: bob.cookie }, { token: bob.token }]) {
      const res = await order.GET(req(`/api/orders/${orderId}`, who), ctx);
      expect(res.status).toBe(404);
      expect(JSON.stringify(await res.json())).not.toContain(alice.email);
    }
    expect((await order.GET(req(`/api/orders/${orderId}`, { token: alice.token }), ctx)).status).toBe(200);
  });

  it("over REST: B's password change, log out everywhere and token list leave A alone", async () => {
    const password = await import("@/app/api/auth/password/route");
    const logoutAll = await import("@/app/api/auth/logout-all/route");
    const me = await import("@/app/api/me/route");
    const tokens = await import("@/app/api/tokens/route");
    expect((await password.POST(req("/api/auth/password", { method: "POST", cookie: bob.cookie, body: { current_password: "correct horse battery", new_password: "another long passphrase" } }))).status).toBe(204);
    expect((await me.GET(req("/api/me", { cookie: alice.cookie }))).status).toBe(200);
    const list = (await (await tokens.GET(req("/api/tokens", { cookie: bob.cookie }))).json()) as { tokens: { id: string }[] };
    expect(list.tokens).toHaveLength(1);
    expect((await logoutAll.POST(req("/api/auth/logout-all", { method: "POST", cookie: bob.cookie }))).status).toBe(200);
    expect((await me.GET(req("/api/me", { cookie: bob.cookie }))).status).toBe(401);
    expect((await me.GET(req("/api/me", { cookie: alice.cookie }))).status).toBe(200);
    // A's own sessions and tokens still work after all of B's account actions.
    expect((await (await import("@/app/api/orders/route")).GET(req("/api/orders", { token: alice.token }))).status).toBe(200);
  });

  it("over MCP: cart, order tracking, cancel", async () => {
    expect((await expectOk<CartView>(bob.mcp, "view_cart")).items).toEqual([]);
    expect((await expectError(bob.mcp, "track_order", { order_id: orderId })).code).toBe("ORDER_NOT_FOUND");
    expect((await expectError(bob.mcp, "cancel_order", { order_id: orderId })).code).toBe("ORDER_NOT_FOUND");
    const own = await call(bob.mcp, "track_order");
    expect(own.ok).toBe(false); // B has no order of his own to default to
    const seen = await expectOk<OrderView>(alice.mcp, "track_order", { order_id: orderId });
    expect(seen.order_id).toBe(orderId);
    expect((await expectOk<CartView>(alice.mcp, "view_cart")).items).toHaveLength(1);
  });
});
