import type { Client } from "@modelcontextprotocol/client";
import { beforeAll, describe, expect, it } from "vitest";

import { connect, expectOk, mintToken, setupDb } from "./helpers";

const BASE = "http://twiggy.test";
let cookie = "";
let mcp: Client;

function req(path: string, method = "GET", body?: unknown): Request {
  return new Request(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", host: "twiggy.test", origin: BASE, cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const params = <T>(p: T) => ({ params: Promise.resolve(p) });

interface Hit {
  restaurant_id: string;
  price_band: number;
  matching_dishes: { dish_id: string; allergens: string[] }[];
}
interface Found {
  results: Hit[];
  notes: string[];
}

async function restSearch(query: string): Promise<Response> {
  const { GET } = await import("@/app/api/restaurants/route");
  return GET(req(`/api/restaurants${query}`), params({}));
}

beforeAll(async () => {
  await setupDb();
  const profile = { diet: "nonveg", allergens: ["peanut"], city: "Bengaluru" };
  const { POST } = await import("@/app/api/auth/signup/route");
  const res = await POST(req("/api/auth/signup", "POST", { email: "m2api@example.com", password: "a long password", profile }));
  cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  mcp = await connect(await mintToken(profile));
});

describe("M2 search over REST and MCP", () => {
  it("REST and MCP search return the same restaurants in the same order for every filter mix", async () => {
    const mixes: Record<string, string | number | boolean>[] = [
      {},
      { veg: true },
      { cuisine: "South Indian", max_price: 250 },
      { min_rating: 4, sort: "rating" },
      { max_eta_minutes: 40, sort: "eta" },
      { max_price_band: 2, sort: "price" },
      { q: "biryani", jain: false, min_spice: 2, limit: 3 },
      { max_spice: 1, veg: true, max_price_band: 3, limit: 20 },
    ];
    let nonEmpty = 0;
    for (const mix of mixes) {
      const qs = "?" + new URLSearchParams(Object.entries(mix).map(([k, v]) => [k, String(v)])).toString();
      const rest = (await (await restSearch(mix && Object.keys(mix).length ? qs : "")).json()) as Found;
      const { q, ...others } = mix;
      const viaMcp = await expectOk<Found>(mcp, "search_restaurants", { ...others, ...(q === undefined ? {} : { query: q }) });
      nonEmpty += rest.results.length > 0 ? 1 : 0;
      expect(viaMcp.results.map((h) => h.restaurant_id)).toEqual(rest.results.map((h) => h.restaurant_id));
      expect(viaMcp.results.map((h) => h.matching_dishes.map((d) => d.dish_id))).toEqual(rest.results.map((h) => h.matching_dishes.map((d) => d.dish_id)));
      // A signed-up user sits at the sample address and is told so; a token user is not.
      expect(viaMcp.notes).toEqual(rest.notes.filter((n) => !n.startsWith("Distances and times are from the sample address")));
    }
    expect(nonEmpty).toBeGreaterThanOrEqual(6);
  });

  it("REST refuses an unknown query key and names it", async () => {
    const res = await restSearch("?max_prize=300");
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string; hint?: string } };
    expect(body.error.code).toBe("INVALID_INPUT");
    expect(body.error.message).toContain("max_prize");
    expect(body.error.hint).toContain("max_price");
    expect((await restSearch("?q=dosa&veg=true")).status).toBe(200);
  });

  it("REST exclude_allergens leaves out dishes with that allergen", async () => {
    const all = (await (await restSearch("?limit=20")).json()) as Found;
    const withDairy = all.results.flatMap((h) => h.matching_dishes).filter((d) => d.allergens.includes("dairy"));
    expect(withDairy.length).toBeGreaterThan(0);
    const res = await restSearch("?limit=20&exclude_allergens=dairy,%20soy");
    expect(res.status).toBe(200);
    const dishes = ((await res.json()) as Found).results.flatMap((h) => h.matching_dishes);
    expect(dishes.length).toBeGreaterThan(0);
    expect(dishes.some((d) => d.allergens.includes("dairy") || d.allergens.includes("soy"))).toBe(false);
    // Added to the profile's peanut, never instead of it.
    expect(dishes.some((d) => d.allergens.includes("peanut"))).toBe(false);
  });
});
