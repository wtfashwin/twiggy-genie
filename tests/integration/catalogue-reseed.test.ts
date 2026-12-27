import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDb } from "@/server/db/client";
import { dishes, restaurants } from "@/server/db/schema";
import { ensureCatalogue } from "@/server/db/seed";

import { setupDb } from "./helpers";

beforeAll(async () => {
  await setupDb();
});

async function counts() {
  const db = await getDb();
  return { restaurants: (await db.select({ id: restaurants.id }).from(restaurants)).length, dishes: (await db.select({ id: dishes.id }).from(dishes)).length };
}

describe("ensureCatalogue", () => {
  it("leaves a complete catalogue untouched", async () => {
    const db = await getDb();
    const [one] = await db.select().from(restaurants).limit(1);
    await db.update(restaurants).set({ name: "Edited by hand" }).where(eq(restaurants.id, one!.id));
    await ensureCatalogue(db);
    expect((await db.select().from(restaurants).where(eq(restaurants.id, one!.id)))[0]!.name).toBe("Edited by hand");
    await db.update(restaurants).set({ name: one!.name }).where(eq(restaurants.id, one!.id));
  });

  it("seeds again when a dish is missing, and puts back what was edited", async () => {
    const db = await getDb();
    const full = await counts();
    const [dish] = await db.select().from(dishes).limit(1);
    const [rest] = await db.select().from(restaurants).limit(1);
    await db.update(restaurants).set({ name: "Edited by hand" }).where(eq(restaurants.id, rest!.id));
    await db.delete(dishes).where(eq(dishes.id, dish!.id));
    expect((await counts()).dishes).toBe(full.dishes - 1);
    await ensureCatalogue(db);
    expect(await counts()).toEqual(full);
    expect((await db.select().from(restaurants).where(eq(restaurants.id, rest!.id)))[0]!.name).toBe(rest!.name);
  });

  it("seeds again when a restaurant is missing, even with every other dish present", async () => {
    const db = await getDb();
    const full = await counts();
    const [rest] = await db.select().from(restaurants).limit(1);
    await db.delete(dishes).where(eq(dishes.restaurantId, rest!.id));
    await db.delete(restaurants).where(eq(restaurants.id, rest!.id));
    expect((await counts()).restaurants).toBe(full.restaurants - 1);
    await ensureCatalogue(db);
    expect(await counts()).toEqual(full);
  });

  it("seeds an empty database", async () => {
    const db = await getDb();
    const full = await counts();
    await db.delete(dishes);
    await db.delete(restaurants);
    await ensureCatalogue(db);
    expect(await counts()).toEqual(full);
  });
});
