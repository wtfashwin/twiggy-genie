import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { loadDataset } from "@/server/dataset";
import { openPglite, openPostgres, setDb, type Db } from "@/server/db/client";
import { migrateDb } from "@/server/db/migrate";
import { seedCatalogue } from "@/server/db/seed";
import { dishes, restaurants } from "@/server/db/schema";
import { getCatalogue } from "@/server/services/catalogue";

import { createTestDatabase, setupDb } from "./helpers";

const reload = () => {
  globalThis.__twiggyCatalogue = undefined;
};

afterEach(() => {
  vi.restoreAllMocks();
  reload();
});

describe("the catalogue read from a seeded database", () => {
  let db: Db;
  beforeAll(async () => {
    db = await setupDb();
  });

  it("replaces a restaurant or dish name that is unsafe to show, keeps every other name, and logs each replacement", async () => {
    const [restaurant] = await db.select().from(restaurants).limit(1);
    const [dish] = await db.select().from(dishes).where(eq(dishes.restaurantId, restaurant!.id)).limit(1);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const blank = "  \t ";
    await db.update(restaurants).set({ name: blank }).where(eq(restaurants.id, restaurant!.id));
    await db.update(dishes).set({ name: blank }).where(eq(dishes.id, dish!.id));
    try {
      reload();
      const cat = await getCatalogue();
      const shownRestaurant = cat.restaurants.get(restaurant!.id)!;
      const shownDish = cat.dishes.get(dish!.id)!;
      expect(shownRestaurant.name).not.toBe(blank);
      expect(shownRestaurant.name).toContain(restaurant!.id);
      expect(shownDish.name).not.toBe(blank);
      expect(shownDish.name).toContain(dish!.id);
      expect(shownDish.baseName).toBe(shownDish.name);
      expect(warn).toHaveBeenCalledTimes(2);
      const [other] = [...cat.dishes.values()].filter((d) => d.id !== dish!.id);
      const stored = await db.select().from(dishes).where(eq(dishes.id, other!.id));
      expect(other!.name).toBe(stored[0]!.name);
    } finally {
      await db.update(restaurants).set({ name: restaurant!.name }).where(eq(restaurants.id, restaurant!.id));
      await db.update(dishes).set({ name: dish!.name }).where(eq(dishes.id, dish!.id));
    }
  });

  it("is loaded once and shared by every caller", async () => {
    reload();
    expect(await getCatalogue()).toBe(await getCatalogue());
  });
});

describe("the catalogue read from a database nobody seeded", () => {
  it("refuses with a hint to set the database up, and loads on the next call once it is seeded", async () => {
    const server = process.env.TEST_DATABASE_URL;
    const empty = server ? await openPostgres(await createTestDatabase(server)) : await openPglite();
    await migrateDb(empty);
    setDb(empty);
    reload();
    await expect(getCatalogue()).rejects.toThrow(/empty/i);
    await seedCatalogue(empty, await loadDataset());
    const cat = await getCatalogue();
    expect(cat.restaurants.size).toBeGreaterThan(0);
  });
});
