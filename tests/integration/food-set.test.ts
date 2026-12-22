import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { CUSTOM_ALLERGEN_MAX_LENGTH, CUSTOM_ALLERGENS_MAX, DEFAULT_CITY } from "@/core/constants";
import { getDb } from "@/server/db/client";
import { profiles } from "@/server/db/schema";

import { mintToken, setupDb } from "./helpers";

const BASE = "http://twiggy.test";

function req(path: string, init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json", host: "twiggy.test", ...init.headers };
  if (init.cookie) Object.assign(headers, { cookie: init.cookie, origin: BASE });
  return new Request(`${BASE}${path}`, { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}
const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;
let n = 0;
async function signup(body: Record<string, unknown>): Promise<{ res: Response; cookie: string }> {
  const { POST } = await import("@/app/api/auth/signup/route");
  const res = await POST(req("/api/auth/signup", { method: "POST", body: { email: `fs${++n}@example.com`, password: "correct horse battery", ...body }, headers: { "x-forwarded-for": `198.51.100.${n}` } }));
  return { res, cookie: res.status === 201 ? cookieOf(res) : "" };
}
async function view(cookie: string) {
  const { GET } = await import("@/app/api/profile/route");
  return (await (await GET(req("/api/profile", { cookie }))).json()) as Record<string, unknown> & { food_set: boolean; diet: string; allergens: string[]; untracked_allergens: string[]; budget_inr?: number; city: string; deliver_to: { label: string } };
}
async function put(cookie: string, body: unknown) {
  const { PUT } = await import("@/app/api/profile/route");
  return PUT(req("/api/profile", { method: "PUT", cookie, body }));
}

beforeAll(async () => {
  process.env.TRUST_PROXY = "1";
  await setupDb();
});

describe("food not set yet", () => {
  it("signs up with name, email and password only: no restriction, no budget, default city centre, food not set", async () => {
    const { res, cookie } = await signup({ name: "Asha" });
    expect(res.status).toBe(201);
    expect(await view(cookie)).toMatchObject({ food_set: false, diet: "nonveg", allergens: [], untracked_allergens: [], city: DEFAULT_CITY, deliver_to: { label: `${DEFAULT_CITY} city centre` } });
    expect((await view(cookie)).budget_inr).toBeUndefined();
  });

  it("sign-up with a profile counts as set", async () => {
    const { cookie } = await signup({ profile: { diet: "jain", city: "Pune" } });
    expect(await view(cookie)).toMatchObject({ food_set: true, diet: "jain", city: "Pune" });
  });

  it("food_set is a boolean in /api/me too", async () => {
    const { cookie } = await signup({});
    const { GET } = await import("@/app/api/me/route");
    const me = (await (await GET(req("/api/me", { cookie }))).json()) as { profile: { food_set: unknown } };
    expect(me.profile.food_set).toBe(false);
  });

  it("saving diet sets it; saving only a place does not", async () => {
    const { cookie } = await signup({});
    expect((await put(cookie, { city: "Pune" })).status).toBe(200);
    expect(await view(cookie)).toMatchObject({ food_set: false, diet: "nonveg", city: "Pune" });
    expect((await put(cookie, { city: "Pune", diet: "veg" })).status).toBe(200);
    expect(await view(cookie)).toMatchObject({ food_set: true, diet: "veg" });
    // Once set, a place-only save keeps the food.
    expect((await put(cookie, { city: "Mumbai" })).status).toBe(200);
    expect(await view(cookie)).toMatchObject({ food_set: true, diet: "veg", city: "Mumbai" });
  });

  it("saving allergies alone sets it and keeps the saved diet", async () => {
    const { cookie } = await signup({});
    await put(cookie, { city: "Bengaluru", allergens: ["peanut", "mushroom"] });
    expect(await view(cookie)).toMatchObject({ food_set: true, diet: "nonveg", allergens: ["peanut"], untracked_allergens: ["mushroom"] });
  });

  it("an eval token user counts as set", async () => {
    const token = await mintToken({ diet: "veg", city: "Pune" });
    const { GET } = await import("@/app/api/profile/route");
    const p = (await (await GET(req("/api/profile", { headers: { authorization: `Bearer ${token}` } }))).json()) as { food_set: boolean };
    expect(p.food_set).toBe(true);
  });

  it("the column is null until set", async () => {
    const { res, cookie } = await signup({});
    expect(res.status).toBe(201);
    const { GET } = await import("@/app/api/me/route");
    const { account } = (await (await GET(req("/api/me", { cookie }))).json()) as { account: { id: string } };
    const db = await getDb();
    const [row] = await db.select({ at: profiles.foodSetAt }).from(profiles).where(eq(profiles.userId, account.id));
    expect(row!.at).toBeNull();
    await put(cookie, { city: "Pune", diet: "veg" });
    const [after] = await db.select({ at: profiles.foodSetAt }).from(profiles).where(eq(profiles.userId, account.id));
    expect(after!.at).toBeInstanceOf(Date);
  });
});

describe("custom allergy caps", () => {
  it("rejects more custom allergies than the cap", async () => {
    const { cookie } = await signup({});
    const many = Array.from({ length: CUSTOM_ALLERGENS_MAX + 1 }, (_, i) => `food${String.fromCharCode(97 + i)}`);
    const res = await put(cookie, { city: "Pune", diet: "veg", allergens: many });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("INVALID_INPUT");
  });

  it("accepts exactly the cap", async () => {
    const { cookie } = await signup({});
    const some = Array.from({ length: CUSTOM_ALLERGENS_MAX }, (_, i) => `food${String.fromCharCode(97 + i)}`);
    expect((await put(cookie, { city: "Pune", diet: "veg", allergens: some })).status).toBe(200);
    expect((await view(cookie)).untracked_allergens).toHaveLength(CUSTOM_ALLERGENS_MAX);
  });

  it("rejects a custom allergy longer than the cap", async () => {
    const { cookie } = await signup({});
    const res = await put(cookie, { city: "Pune", diet: "veg", allergens: ["a".repeat(CUSTOM_ALLERGEN_MAX_LENGTH + 1)] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("INVALID_INPUT");
  });
});

describe("profile save edge cases", () => {
  it("a diet-only save keeps the saved allergies, custom ones too", async () => {
    const { cookie } = await signup({});
    await put(cookie, { city: "Pune", diet: "veg", allergens: ["peanut", "mushroom"] });
    expect((await put(cookie, { city: "Pune", diet: "jain" })).status).toBe(200);
    expect(await view(cookie)).toMatchObject({ diet: "jain", allergens: ["peanut"], untracked_allergens: ["mushroom"] });
    // An explicit empty list still clears them.
    await put(cookie, { city: "Pune", allergens: [] });
    expect(await view(cookie)).toMatchObject({ allergens: [], untracked_allergens: [] });
  });

  it("rejects a budget that is not a whole number from 1 to the cap, and says what to enter", async () => {
    const { cookie } = await signup({});
    for (const budget of [-5, 0, 1.5, 99999999]) {
      const res = await put(cookie, { city: "Pune", budget });
      expect(res.status, String(budget)).toBe(400);
      const body = (await res.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe("INVALID_INPUT");
      expect(body.error.message).toMatch(/whole number of rupees/);
    }
    expect((await put(cookie, { city: "Pune", budget: 750 })).status).toBe(200);
    expect((await view(cookie)).budget_inr).toBe(750);
    expect((await put(cookie, { city: "Pune", budget: null })).status).toBe(200);
    expect((await view(cookie)).budget_inr).toBeUndefined();
  });

  it("a save without a city keeps the saved city", async () => {
    const { cookie } = await signup({});
    await put(cookie, { city: "Pune" });
    expect((await put(cookie, { diet: "veg" })).status).toBe(200);
    expect(await view(cookie)).toMatchObject({ city: "Pune", diet: "veg" });
  });
});

describe("final fixes: strict profile body, first save time, missing row", () => {
  it("rejects an unknown key with 400 INVALID_INPUT, names it, and keeps the saved allergies", async () => {
    const { cookie } = await signup({});
    await put(cookie, { city: "Pune", diet: "veg", allergens: ["peanut", "mushroom"] });
    const res = await put(cookie, { city: "Pune", custom_allergens: [] });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("INVALID_INPUT");
    expect(body.error.message).toContain("custom_allergens");
    expect(body.error.message).toContain('"allergens"');
    expect(await view(cookie)).toMatchObject({ allergens: ["peanut"], untracked_allergens: ["mushroom"] });
  });

  it("keeps the time of the first food save across later saves", async () => {
    const { cookie } = await signup({});
    const { GET } = await import("@/app/api/me/route");
    const { account } = (await (await GET(req("/api/me", { cookie }))).json()) as { account: { id: string } };
    const db = await getDb();
    const at = async () => (await db.select({ at: profiles.foodSetAt }).from(profiles).where(eq(profiles.userId, account.id)))[0]!.at!;
    await put(cookie, { city: "Pune", diet: "veg" });
    const first = await at();
    await new Promise((r) => setTimeout(r, 25));
    await put(cookie, { city: "Pune", diet: "jain" });
    expect((await at()).getTime()).toBe(first.getTime());
  });

  it("fails with PROFILE_MISSING when the account has no profile row", async () => {
    const { cookie } = await signup({});
    const { GET } = await import("@/app/api/me/route");
    const { account } = (await (await GET(req("/api/me", { cookie }))).json()) as { account: { id: string } };
    const db = await getDb();
    await db.delete(profiles).where(eq(profiles.userId, account.id));
    const { updateProfile } = await import("@/server/services/auth");
    await expect(updateProfile(account.id, { city: "Pune", diet: "veg" })).rejects.toMatchObject({ code: "PROFILE_MISSING" });
  });
});
