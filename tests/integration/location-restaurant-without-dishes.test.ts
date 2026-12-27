import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { buildCatalogue } from "@/core/catalogue";
import { describePoint } from "@/server/services/location";
import { getCatalogue } from "@/server/services/catalogue";

import { setupDb } from "./helpers";

beforeAll(async () => {
  await setupDb();
});
afterEach(() => {
  globalThis.__twiggyCatalogue = undefined;
});

describe("describePoint over a restaurant that lists no dishes", () => {
  it("counts the restaurant as in reach but has no delivery time to quote", async () => {
    const cat = await getCatalogue();
    const open = [...cat.restaurants.values()].find((r) => r.isOpen)!;
    const withDishes = await describePoint({ lat: open.lat, lng: open.lng });
    expect(withDishes).toMatchObject({ serviceable: true });
    expect((withDishes as { fastest_eta_min?: number }).fastest_eta_min).toBeDefined();

    globalThis.__twiggyCatalogue = Promise.resolve(buildCatalogue([open], []));
    const bare = await describePoint({ lat: open.lat, lng: open.lng });
    expect(bare).toMatchObject({ serviceable: true, city: open.city, restaurants_in_reach: 1 });
    expect((bare as { fastest_eta_min?: number }).fastest_eta_min).toBeUndefined();
  });
});
