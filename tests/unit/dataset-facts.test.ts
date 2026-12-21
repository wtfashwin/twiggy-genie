import { beforeAll, describe, expect, it } from "vitest";

import { baseDishName } from "@/core/dataset";
import { loadDataset, type Dataset } from "@/server/dataset";

// Pins the dataset facts the design depends on. If the organisers ship a new
// version, these fail first and tell us which assumption broke.

let ds: Dataset;

beforeAll(async () => {
  ds = await loadDataset();
});

describe("dataset facts", () => {
  it("has the advertised shape", () => {
    expect(ds.restaurants).toHaveLength(120);
    expect(ds.dishes).toHaveLength(3000);
    expect(ds.intents).toHaveLength(40);
  });

  it("has exactly nine closed restaurants", () => {
    expect(ds.restaurants.filter((r) => !r.is_open).map((r) => r.id)).toEqual([
      "R013", "R026", "R039", "R052", "R065", "R078", "R091", "R104", "R117",
    ]);
  });

  it("puts soy in every Chinese dish", () => {
    const chinese = new Set(ds.restaurants.filter((r) => r.cuisine === "Chinese").map((r) => r.id));
    const dishes = ds.dishes.filter((d) => chinese.has(d.restaurant_id));
    expect(dishes.length).toBeGreaterThan(0);
    expect(dishes.every((d) => d.allergens.includes("soy"))).toBe(true);
  });

  it("has no biryani restaurant in Bengaluru, Delhi or Pune", () => {
    const cities = new Set(ds.restaurants.filter((r) => r.cuisine === "Biryani").map((r) => r.city));
    for (const city of ["Bengaluru", "Delhi", "Pune"]) expect(cities.has(city as never)).toBe(false);
  });

  it("labels every same-base dish identically", () => {
    const labels = new Map<string, string>();
    for (const d of ds.dishes) {
      const key = baseDishName(d.name);
      const value = JSON.stringify([d.veg_type, d.jain_friendly, [...d.allergens].sort()]);
      expect(labels.get(key) ?? value, key).toBe(value);
      labels.set(key, value);
    }
    expect(labels.size).toBe(46);
  });
});
