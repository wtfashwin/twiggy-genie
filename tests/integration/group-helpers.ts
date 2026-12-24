import type { Client } from "@modelcontextprotocol/client";
import { eq } from "drizzle-orm";
import { expect } from "vitest";

import { getDb } from "@/server/db/client";
import { cartItems, groupContributions, groupOrders, users } from "@/server/db/schema";
import { getCatalogue } from "@/server/services/catalogue";

import { connect } from "./helpers";

export const BASE = "http://twiggy.test";
let ipCounter = 0;

export function req(path: string, init: { method?: string; body?: unknown; cookie?: string; token?: string; ip?: string; origin?: string } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json", host: "twiggy.test", "x-forwarded-for": init.ip ?? `10.7.0.${++ipCounter}` };
  if (init.cookie) Object.assign(headers, { cookie: init.cookie, origin: init.origin ?? BASE });
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  return new Request(`${BASE}${path}`, { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}

export interface Person {
  name: string;
  email: string;
  cookie: string;
  token: string;
  mcp: Client;
}

export async function person(name: string, profile: { diet: string; allergens?: string[]; city?: string; budget?: number }): Promise<Person> {
  const signup = await import("@/app/api/auth/signup/route");
  const tokens = await import("@/app/api/tokens/route");
  const email = `${name.toLowerCase().replaceAll(/[^a-z]/g, "")}${++ipCounter}@example.com`;
  const res = await signup.POST(req("/api/auth/signup", { method: "POST", body: { email, password: "correct horse battery", name, profile: { city: "Pune", ...profile } } }));
  expect(res.status).toBe(201);
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  const { token } = (await (await tokens.POST(req("/api/tokens", { method: "POST", cookie, body: {} }))).json()) as { token: string };
  return { name, email, cookie, token, mcp: await connect(token) };
}

/** A REST call as this person, over their session cookie. Returns the status and JSON body. */
export async function rest<T = Record<string, unknown>>(who: Person, path: string, method = "GET", body?: unknown, extra: { ip?: string; origin?: string } = {}): Promise<{ status: number; body: T; headers: Headers }> {
  const route = await routeFor(path);
  const handler = route[method];
  if (!handler) throw new Error(`${path} has no ${method}`);
  const res = await handler(req(path, { method, cookie: who.cookie, body, ...extra }));
  return { status: res.status, body: (await res.json()) as T, headers: res.headers };
}

type Handlers = Record<string, ((request: Request) => Promise<Response>) | undefined>;

async function routeFor(path: string): Promise<Handlers> {
  switch (path) {
    case "/api/groups":
      return import("@/app/api/groups/route");
    case "/api/groups/current":
      return import("@/app/api/groups/current/route");
    case "/api/groups/share":
      return import("@/app/api/groups/share/route");
    case "/api/groups/join":
      return import("@/app/api/groups/join/route");
    case "/api/groups/leave":
      return import("@/app/api/groups/leave/route");
    case "/api/cart":
      return import("@/app/api/cart/route");
    case "/api/cart/items":
      return import("@/app/api/cart/items/route");
    case "/api/profile":
      return import("@/app/api/profile/route");
    default:
      throw new Error(`no route for ${path}`);
  }
}

export const codeOf = (shareUrl: string): string => shareUrl.split("/group/")[1]!;

export async function userId(p: Person): Promise<string> {
  const db = await getDb();
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, p.email));
  return row!.id;
}

/** In an open group, the host's cart qty of every dish is the sum of what the members put in. Call it at the end of a scenario. */
export async function expectGroupInvariant(host: Person): Promise<void> {
  const db = await getDb();
  const hostId = await userId(host);
  const [group] = await db.select().from(groupOrders).where(eq(groupOrders.hostId, hostId));
  if (!group || group.status !== "open") return;
  const lines = await db.select().from(cartItems).where(eq(cartItems.userId, hostId));
  const parts = await db.select().from(groupContributions).where(eq(groupContributions.groupId, group.id));
  const sums = new Map<string, number>();
  for (const c of parts) sums.set(c.dishId, (sums.get(c.dishId) ?? 0) + c.qty);
  expect(new Map(lines.map((l) => [l.dishId, l.qty]))).toEqual(sums);
}

export interface Menu {
  restaurantId: string;
  /** Veg, no allergens at all. */
  plain: string[];
  nonveg: string[];
  peanut: string[];
  /** A dish in another open Pune restaurant. */
  elsewhere: string;
}

/** An open Pune restaurant with veg, non-veg and peanut dishes, chosen from the data, plus a dish from a different restaurant. */
export async function pickMenu(): Promise<Menu> {
  const cat = await getCatalogue();
  const open = [...cat.restaurants.values()].filter((r) => r.city === "Pune" && r.isOpen).sort((a, b) => a.id.localeCompare(b.id));
  const byPrice = (a: { priceInr: number; id: string }, b: { priceInr: number; id: string }) => a.priceInr - b.priceInr || a.id.localeCompare(b.id);
  for (const r of open) {
    const dishes = cat.dishesByRestaurant.get(r.id)!;
    const plain = dishes.filter((d) => d.vegType === "veg" && d.allergens.length === 0).sort(byPrice);
    const nonveg = dishes.filter((d) => d.vegType === "nonveg" && !d.allergens.includes("peanut")).sort(byPrice);
    const peanut = dishes.filter((d) => d.vegType === "veg" && d.allergens.includes("peanut")).sort(byPrice);
    const other = open.find((o) => o.id !== r.id);
    if (plain.length >= 2 && nonveg.length >= 1 && peanut.length >= 1 && other) {
      return {
        restaurantId: r.id,
        plain: plain.map((d) => d.id),
        nonveg: nonveg.map((d) => d.id),
        peanut: peanut.map((d) => d.id),
        elsewhere: cat.dishesByRestaurant.get(other.id)!.sort(byPrice)[0]!.id,
      };
    }
  }
  throw new Error("no suitable restaurant in the data");
}
