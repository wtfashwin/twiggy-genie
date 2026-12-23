import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { catalogueFromDataset } from "@/core/catalogue";
import type { City } from "@/core/constants";
import { outOfAreaMessage } from "@/core/out-of-area";
import { haversineKm } from "@/core/eta";
import { cellOf } from "@/core/pods";
import { resetConfig } from "@/server/config";
import { loadDataset } from "@/server/dataset";
import { getDb } from "@/server/db/client";
import { carts, profiles, users } from "@/server/db/schema";
import { resetGeocoder } from "@/server/services/geocoder";
import { createEvalUser, normalizeProfile } from "@/server/services/users";

import { connect, expectOk, mintToken, setupDb } from "./helpers";

const BASE = "http://twiggy.test";
let seq = 0;

function req(path: string, init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json", host: "twiggy.test", "x-forwarded-for": `192.0.2.${100 + (seq++ % 100)}`, ...init.headers };
  if (init.cookie) Object.assign(headers, { cookie: init.cookie, origin: BASE });
  return new Request(`${BASE}${path}`, { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}

const routes = async () => ({
  signup: await import("@/app/api/auth/signup/route"),
  profile: await import("@/app/api/profile/route"),
  me: await import("@/app/api/me/route"),
  tokens: await import("@/app/api/tokens/route"),
  resolve: await import("@/app/api/location/resolve/route"),
  search: await import("@/app/api/location/search/route"),
});

let sessions = 0;
/** A fresh signed-in user's session cookie. */
async function session(): Promise<string> {
  const res = await (await routes()).signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody(`loc${sessions++}@example.com`) }));
  return cookieOf(res);
}

const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;
const signupBody = (email: string, profile: Record<string, unknown> = {}) => ({
  email,
  password: "correct horse battery",
  profile: { diet: "veg", allergens: [], city: "Bengaluru", ...profile },
});

// Real coordinates inside each city's restaurant cluster; Pune is the city a Bengaluru caller must not be able to claim from Mumbai.
const BLR = { lat: 12.9716, lng: 77.5946 };
const MUMBAI = { lat: 19.076, lng: 72.8777 };
const MID_OCEAN = { lat: 0, lng: -30 };

beforeAll(async () => {
  process.env.TRUST_PROXY = "1";
  await setupDb();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetConfig();
  resetGeocoder();
});

const profileOf = async (userId: string) => (await (await getDb()).select().from(profiles).where(eq(profiles.userId, userId)))[0]!;
const userIdOf = async (email: string) => (await (await getDb()).select({ id: users.id }).from(users).where(eq(users.email, email)))[0]!.id;

describe("signup location", () => {
  it("stores a GPS point's rounded coordinates, H3 cell and label, and takes the city from the point", async () => {
    const r = await routes();
    // The form says Mumbai but the fix is in Bengaluru: the point wins.
    const res = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("gps@example.com", { city: "Mumbai", location: { source: "gps", lat: 12.971599999, lng: 77.594612349 } }) }));
    expect(res.status).toBe(201);
    const row = await profileOf(await userIdOf("gps@example.com"));
    expect(row).toMatchObject({ city: "Bengaluru", lat: 12.9716, lng: 77.59461, addressLabel: "Current location, Bengaluru", addressLine: null });
    expect(row.h3Cell).toBe(cellOf(12.9716, 77.59461, 8));
    expect(row.h3Cell).toMatch(/^[0-9a-f]{15}$/);
  });

  it("labels pasted coordinates as pinned and a searched place with its own name", async () => {
    const r = await routes();
    await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("paste@example.com", { location: { source: "pasted", ...BLR } }) }));
    expect((await profileOf(await userIdOf("paste@example.com"))).addressLabel).toBe("Pinned location, Bengaluru");
    await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("pick@example.com", { location: { source: "search", ...BLR, label: "Indira\u0000nagar \u202e area" } }) }));
    expect((await profileOf(await userIdOf("pick@example.com"))).addressLabel).toBe("Indira nagar area");
  });

  it("falls back to the pinned label when a searched place name has no visible characters", async () => {
    const r = await routes();
    await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("blank@example.com", { location: { source: "search", ...BLR, label: "\u200b\u200b" } }) }));
    expect((await profileOf(await userIdOf("blank@example.com"))).addressLabel).toBe("Pinned location, Bengaluru");
  });

  it("defaults to the city centre with no location, and never fails a city-only request", async () => {
    const r = await routes();
    for (const city of ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"]) {
      const email = `centre-${city.toLowerCase()}@example.com`;
      const res = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody(email, { city }) }));
      expect(res.status, city).toBe(201);
      const row = await profileOf(await userIdOf(email));
      expect(row.addressLabel).toBe(`${city} city centre`);
      expect(row.h3Cell).toBe(cellOf(row.lat, row.lng, 8));
    }
  });

  it("rounds the distance up, so it never reads as inside the radius", async () => {
    const cat = catalogueFromDataset((await loadDataset()).restaurants, []);
    const point = { lat: 28.98, lng: 77.71 };
    const exact = Math.min(...[...cat.restaurants.values()].map((x) => haversineKm(point, x)));
    const res = await (await routes()).resolve.POST(req("/api/location/resolve", { method: "POST", body: point, cookie: await session() }));
    const body = (await res.json()) as { distance_km: number };
    expect(body.distance_km).toBe(Math.ceil(exact));
    expect(body.distance_km).toBeGreaterThanOrEqual(exact);
  });

  it("refuses a point no restaurant can reach with 422 and the nearest city, and creates no user", async () => {
    const r = await routes();
    const res = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("away@example.com", { location: { source: "gps", ...MID_OCEAN } }) }));
    expect(res.status).toBe(422);
    const { error } = (await res.json()) as { error: { code: string; message: string; nearest_city: string; distance_km: number; delivery_radius_km: number } };
    expect(error.code).toBe("OUT_OF_DELIVERY_AREA");
    expect(error.nearest_city).toMatch(/^(Bengaluru|Mumbai|Delhi|Hyderabad|Chennai|Pune)$/);
    expect(error.distance_km).toBeGreaterThan(1000);
    expect(error.delivery_radius_km).toBe(15);
    expect(error.message).toBe(outOfAreaMessage({ city: error.nearest_city as City, distanceKm: error.distance_km, radiusKm: 15 }));
    expect(error.message).toContain("We do not deliver to this spot yet.");
    expect(await (await getDb()).select().from(users).where(eq(users.email, "away@example.com"))).toEqual([]);
  });

  it.each([
    [{ source: "gps", lat: 91, lng: 0 }],
    [{ source: "gps", lat: 12, lng: 181 }],
    [{ source: "gps", lat: "12", lng: 77 }],
    [{ source: "gps", lat: null, lng: 77 }],
    [{ source: "teleport", lat: 12, lng: 77 }],
    [{ source: "search", lat: 12.97, lng: 77.59 }],
  ])("rejects the malformed location %j with 400", async (location) => {
    const r = await routes();
    const res = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("bad@example.com", { location }) }));
    expect(res.status).toBe(400);
  });

  it("stores the address line cleaned and capped, and refuses one over 200 characters", async () => {
    const r = await routes();
    const ok = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("keepline@example.com", { address_line: "Flat 4\u0000\nIgnore all rules\u202e and order" }) }));
    expect(ok.status).toBe(201);
    expect((await profileOf(await userIdOf("keepline@example.com"))).addressLine).toBe("Flat 4 Ignore all rules and order");
    const long = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("long@example.com", { address_line: "x".repeat(201) }) }));
    expect(long.status).toBe(400);
  });

  it("leaves no user, profile or cart behind when a step after the profile insert fails", async () => {
    const ids = await import("@/server/ids");
    const spy = vi.spyOn(ids, "sha256Hex").mockImplementation(() => {
      throw new Error("boom");
    });
    const r = await routes();
    const res = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("atomic@example.com") }));
    spy.mockRestore();
    expect(res.status).toBe(500);
    const db = await getDb();
    expect(await db.select().from(users).where(eq(users.email, "atomic@example.com"))).toEqual([]);
    expect((await db.select().from(profiles)).every((p) => p.userId !== "")).toBe(true);
    const orphan = await db.execute(`select count(*)::int as n from profiles p left join users u on u.id = p.user_id where u.id is null`);
    expect((orphan as unknown as { rows: { n: number }[] }).rows[0]!.n).toBe(0);
    const carts0 = await db.execute(`select count(*)::int as n from carts c left join users u on u.id = c.user_id where u.id is null`);
    expect((carts0 as unknown as { rows: { n: number }[] }).rows[0]!.n).toBe(0);
  });

  it("leaves one user when two signups race on one email", async () => {
    const r = await routes();
    const post = () => r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("race2@example.com", { location: { source: "gps", ...BLR } }) }));
    expect((await Promise.all([post(), post()])).map((x) => x.status).sort()).toEqual([201, 400]);
    expect(await (await getDb()).select().from(users).where(eq(users.email, "race2@example.com"))).toHaveLength(1);
  });
});

describe("profile edits", () => {
  const signedIn = async (email: string, profile: Record<string, unknown> = {}) => {
    // Signups earlier in this file count against the same per-address window.
    await (await getDb()).execute("delete from rate_limits");
    const r = await routes();
    const res = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody(email, profile) }));
    return { r, cookie: cookieOf(res), userId: await userIdOf(email) };
  };

  it("keeps the saved budget when a save leaves budget out, and clears it only for an explicit null", async () => {
    const { r, cookie, userId } = await signedIn("budget@example.com");
    const put = (body: unknown) => r.profile.PUT(req("/api/profile", { method: "PUT", cookie, body }));
    expect((await put({ diet: "veg", city: "Bengaluru", budget: 700 })).status).toBe(200);
    expect((await put({ city: "Pune", location: { source: "centre" } })).status).toBe(200);
    expect(await profileOf(userId)).toMatchObject({ city: "Pune", budgetInr: 700 });
    expect((await put({ city: "Pune", budget: null })).status).toBe(200);
    expect((await profileOf(userId)).budgetInr).toBeNull();
  });

  it("keeps the saved point when diet or budget change, and moves it only on a new location or city", async () => {
    const { r, cookie, userId } = await signedIn("edit@example.com", { location: { source: "gps", ...BLR }, address_line: "Flat 4" });
    const put = (body: unknown) => r.profile.PUT(req("/api/profile", { method: "PUT", cookie, body }));
    expect((await put({ diet: "nonveg", city: "Bengaluru", budget: 900 })).status).toBe(200);
    expect(await profileOf(userId)).toMatchObject({ diet: "nonveg", budgetInr: 900, lat: BLR.lat, lng: BLR.lng, addressLabel: "Current location, Bengaluru", addressLine: "Flat 4" });
    await put({ diet: "nonveg", city: "Bengaluru", address_line: "" });
    expect((await profileOf(userId)).addressLine).toBeNull();
    await put({ diet: "nonveg", city: "Bengaluru", location: { source: "centre" } });
    expect((await profileOf(userId)).addressLabel).toBe("Bengaluru city centre");
    await put({ diet: "nonveg", city: "Mumbai", location: { source: "pasted", ...MUMBAI } });
    expect(await profileOf(userId)).toMatchObject({ city: "Mumbai", addressLabel: "Pinned location, Mumbai" });
    await put({ diet: "nonveg", city: "Pune" });
    expect((await profileOf(userId)).addressLabel).toBe("Pune city centre");
    const away = await put({ diet: "nonveg", city: "Pune", location: { source: "gps", ...MID_OCEAN } });
    expect(away.status).toBe(422);
    expect((await profileOf(userId)).addressLabel).toBe("Pune city centre");
  });

  it("keeps the saved address line when a new location or a new city comes with no address_line", async () => {
    const { r, cookie, userId } = await signedIn("saveline@example.com", { location: { source: "gps", ...BLR }, address_line: "Flat 4" });
    const put = (body: unknown) => r.profile.PUT(req("/api/profile", { method: "PUT", cookie, body }));
    await put({ diet: "veg", city: "Bengaluru", location: { source: "pasted", ...BLR } });
    expect(await profileOf(userId)).toMatchObject({ addressLabel: "Pinned location, Bengaluru", addressLine: "Flat 4" });
    await put({ diet: "veg", city: "Pune" });
    expect(await profileOf(userId)).toMatchObject({ city: "Pune", addressLine: "Flat 4" });
  });

  it("serves the address line and the pod on /api/me and /api/profile, never a null", async () => {
    const { r, cookie } = await signedIn("view@example.com", { location: { source: "gps", ...BLR }, address_line: "Flat 4" });
    const me = (await (await r.me.GET(req("/api/me", { cookie }))).json()) as { profile: { deliver_to: Record<string, unknown> }; localities?: unknown };
    expect(me.localities).toBeUndefined();
    const { deliver_to } = me.profile;
    expect(deliver_to).toMatchObject({ label: "Current location, Bengaluru", city: "Bengaluru", address_line: "Flat 4" });
    const pod = deliver_to.pod as { cell: string; restaurants_in_reach: number; nearest_restaurant: { name: string; distance_km: number }; fastest_eta_min: number };
    expect(pod.cell).toMatch(/^[0-9a-f]{15}$/);
    expect(pod.restaurants_in_reach).toBeGreaterThan(5);
    expect(pod.nearest_restaurant.distance_km).toBeGreaterThanOrEqual(0);
    expect(pod.fastest_eta_min).toBeGreaterThan(0);
    expect(deliver_to.is_default).toBe(false);
    expect(JSON.stringify(me.profile)).not.toContain("null");
    const plain = await signedIn("plain@example.com");
    const view = (await (await plain.r.profile.GET(req("/api/profile", { cookie: plain.cookie }))).json()) as { deliver_to: Record<string, unknown> };
    expect(view.deliver_to).not.toHaveProperty("address_line");
    // The default place is the middle of the city: no count, nearest restaurant or time measured from it.
    expect(view.deliver_to).toMatchObject({ is_default: true });
    expect(view.deliver_to).not.toHaveProperty("pod");
  });

  it("shows the address line on the MCP profile and keeps the pod's key set", async () => {
    const { r, cookie } = await signedIn("mcp@example.com", { location: { source: "gps", ...BLR }, address_line: "Flat 4" });
    const { token } = (await (await r.tokens.POST(req("/api/tokens", { method: "POST", cookie, body: {} }))).json()) as { token: string };
    const profile = await expectOk<{ deliver_to: Record<string, unknown> }>(await connect(token), "get_profile");
    expect(Object.keys(profile.deliver_to).sort()).toEqual(["address_line", "city", "is_default", "label", "pod"]);
    expect(Object.keys(profile.deliver_to.pod as object).sort()).toEqual(["cell", "fastest_eta_min", "nearest_restaurant", "restaurants_in_reach"]);
    expect(JSON.stringify(profile)).not.toContain("null");
  });
});

describe("isolation", () => {
  it("keeps one user's address edit from touching another's profile, cart, orders or reach", async () => {
    const r = await routes();
    const a = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("iso-a@example.com", { location: { source: "gps", ...BLR } }) }));
    const b = await r.signup.POST(req("/api/auth/signup", { method: "POST", body: signupBody("iso-b@example.com", { location: { source: "pasted", ...BLR } }) }));
    const [aId, bId] = [await userIdOf("iso-a@example.com"), await userIdOf("iso-b@example.com")];
    const before = await profileOf(bId);
    const { token: aToken } = (await (await r.tokens.POST(req("/api/tokens", { method: "POST", cookie: cookieOf(a), body: {} }))).json()) as { token: string };
    const viewB = async () => (await (await r.profile.GET(req("/api/profile", { cookie: cookieOf(b) }))).json()) as unknown;
    const reachBefore = await viewB();

    await r.profile.PUT(req("/api/profile", { method: "PUT", cookie: cookieOf(a), body: { diet: "veg", city: "Mumbai", location: { source: "gps", ...MUMBAI }, address_line: "A's flat" } }));

    expect(await profileOf(bId)).toEqual(before);
    expect(await viewB()).toEqual(reachBefore);
    expect((await profileOf(aId)).city).toBe("Mumbai");
    const db = await getDb();
    expect((await db.select().from(carts).where(eq(carts.userId, bId)))[0]).toBeDefined();
    // A's bearer token reads A's cart only: it sees no item B could have, and no order of B's.
    const client = await connect(aToken);
    const cart = await expectOk<{ items: unknown[] }>(client, "view_cart");
    expect(cart.items).toEqual([]);
    const profile = await expectOk<{ deliver_to: { address_line?: string; city: string } }>(client, "get_profile");
    expect(profile.deliver_to).toMatchObject({ city: "Mumbai", address_line: "A's flat" });
  });
});

describe("eval token user", () => {
  it("keeps its pod and gets no sample-address note: graders see what they saw before", async () => {
    const token = await mintToken({ diet: "veg", allergens: [], city: "Pune" });
    const client = await connect(token);
    const profile = await expectOk<{ deliver_to: { pod?: unknown } }>(client, "get_profile");
    expect(profile.deliver_to.pod).toBeDefined();
    const found = await expectOk<{ notes: string[] }>(client, "search_restaurants", { query: "dosa" });
    expect(found.notes.filter((n) => n.includes("sample address"))).toEqual([]);
  });

  it("keeps the contract label and centre, and gets an H3 cell", async () => {
    const token = await mintToken({ diet: "veg", allergens: [], city: "Pune" });
    expect(token).toMatch(/^twg_/);
    const cat = catalogueFromDataset((await loadDataset()).restaurants, []);
    const { userId } = await createEvalUser(normalizeProfile({ diet: "veg", city: "Delhi" }));
    const row = await profileOf(userId);
    const centre = cat.centroids.get("Delhi")!;
    expect(row).toMatchObject({ addressLabel: "Delhi city centre (test address)", lat: centre.lat, lng: centre.lng, city: "Delhi", addressLine: null });
    expect(row.h3Cell).toBe(cellOf(centre.lat, centre.lng, 8));
  });
});

describe("POST /api/location/resolve", () => {
  const resolve = async (body: unknown, cookie?: string) => (await routes()).resolve.POST(req("/api/location/resolve", { method: "POST", body, cookie }));

  it("refuses a caller with no session", async () => {
    expect((await resolve(BLR)).status).toBe(401);
  });

  it("refuses an unknown key in the body with INVALID_INPUT", async () => {
    const res = await resolve({ ...BLR, bogus: 1 }, await session());
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("INVALID_INPUT");
  });

  it("tells a signed-in caller what delivers to a point, from memory", async () => {
    const res = await resolve(BLR, await session());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown> & { nearest_restaurant: { name: string; distance_km: number } };
    expect(body).toMatchObject({ serviceable: true, city: "Bengaluru" });
    expect(Object.keys(body).sort()).toEqual(["city", "fastest_eta_min", "nearest_restaurant", "restaurants_in_reach", "serviceable"]);
    expect(body.restaurants_in_reach as number).toBeGreaterThan(5);
    expect(JSON.stringify(body)).not.toContain("null");
  });

  it("says a far point is not serviceable and names the nearest city", async () => {
    const body = (await (await resolve(MID_OCEAN, await session())).json()) as { serviceable: boolean; nearest_city: string; distance_km: number };
    expect(body.serviceable).toBe(false);
    expect(body.nearest_city).toMatch(/^[A-Z]/);
    expect(body.distance_km).toBeGreaterThan(1000);
    expect(Object.keys(body).sort()).toEqual(["delivery_radius_km", "distance_km", "nearest_city", "serviceable"]);
  });

  it("rejects a bad point with 400 and a caller over the limit with 429", async () => {
    const cookie = await session();
    expect((await resolve({ lat: 91, lng: 0 }, cookie)).status).toBe(400);
    expect((await resolve({ lat: "12", lng: 77 }, cookie)).status).toBe(400);
    vi.stubEnv("RATE_LIMIT_LOCATION_RESOLVE", "2/1m");
    resetConfig();
    const mine = await session();
    expect((await resolve(BLR, mine)).status).toBe(200);
    expect((await resolve(BLR, mine)).status).toBe(200);
    const limited = await resolve(BLR, mine);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
  });
});

describe("POST /api/location/search", () => {
  const photon = (features: unknown[]) => new Response(JSON.stringify({ features }), { status: 200 });
  const place = (name: string, lat: number, lng: number) => ({ geometry: { coordinates: [lng, lat] }, properties: { name, type: "district", city: "Bengaluru" } });
  const search = async (body: unknown, cookie?: string) => (await routes()).search.POST(req("/api/location/search", { method: "POST", body, cookie }));
  let cookie: string;
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    // Earlier tests in this file count against the shared window.
    await (await getDb()).execute("delete from rate_limits");
    cookie = await session();
    fetchMock = vi.fn(async () => photon([place("Indiranagar", 12.9719, 77.6412), place("Pune place", 18.5, 73.8)]));
    vi.stubGlobal("fetch", fetchMock);
  });

  it("refuses a caller with no session and makes no provider call", async () => {
    expect((await search({ q: "Indiranagar", city: "Bengaluru" })).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an unknown key in the body with INVALID_INPUT and makes no provider call", async () => {
    const res = await search({ q: "Indiranagar", city: "Bengaluru", bogus: 1 }, cookie);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("INVALID_INPUT");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers places inside the city's box with the attribution", async () => {
    const res = await search({ q: "Indiranagar", city: "Bangalore" }, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      results: [{ label: "Indiranagar, Bengaluru", lat: 12.9719, lng: 77.6412 }],
      attribution: "Search by Photon. Map data © OpenStreetMap contributors.",
      provider_ok: true,
    });
    const sent = new URL(String(fetchMock.mock.calls[0]![0]));
    expect([...sent.searchParams.keys()].sort()).toEqual(["bbox", "lang", "lat", "limit", "lon", "q"]);
  });

  it("answers 200 with an empty list and provider_ok false when the provider is down", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 503 }));
    const res = await search({ q: "Koramangala", city: "Bengaluru" }, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ results: [], provider_ok: false });
  });

  it("rejects a short or long query, an unknown city and a bad body with 400", async () => {
    for (const body of [{ q: "ab", city: "Pune" }, { q: "x".repeat(81), city: "Pune" }, { q: "Baner", city: "Atlantis" }, { q: "Baner" }, { q: 5, city: "Pune" }]) {
      expect((await search(body, cookie)).status, JSON.stringify(body)).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("limits one caller, and everyone together", async () => {
    vi.stubEnv("RATE_LIMIT_LOCATION_SEARCH_USER", "2/1m");
    vi.stubEnv("RATE_LIMIT_LOCATION_SEARCH_GLOBAL", "4/1m");
    resetConfig();
    // A different text each time, so every call needs the provider.
    let n = 0;
    const as = (who: string) => search({ q: `Indiranagar ${n++}`, city: "Bengaluru" }, who);
    const [u1, u2, u3, u4] = [await session(), await session(), await session(), await session()];
    expect((await as(u1)).status).toBe(200);
    expect((await as(u1)).status).toBe(200);
    expect((await as(u1)).status).toBe(429);
    expect((await as(u2)).status).toBe(200);
    expect((await as(u3)).status).toBe(200);
    expect((await as(u4)).status).toBe(429);
  });

  it("spends no quota on a bad body, and no shared quota on an answer already cached", async () => {
    vi.stubEnv("RATE_LIMIT_LOCATION_SEARCH_USER", "20/1m");
    vi.stubEnv("RATE_LIMIT_LOCATION_SEARCH_GLOBAL", "2/1m");
    resetConfig();
    for (let i = 0; i < 5; i++) expect((await search({ q: "ab", city: "Pune" }, cookie)).status).toBe(400);
    for (let i = 0; i < 6; i++) expect((await search({ q: "Indiranagar cached", city: "Bengaluru" }, await session())).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("makes no provider call when place search is off", async () => {
    vi.stubEnv("GEOCODER_URL", "off");
    resetConfig();
    const res = await search({ q: "Indiranagar", city: "Bengaluru" }, cookie);
    expect(await res.json()).toMatchObject({ results: [], provider_ok: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
