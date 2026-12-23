import { beforeAll, describe, expect, it } from "vitest";

import { catalogueFromDataset, type Catalogue } from "@/core/catalogue";
import { CITIES, type City } from "@/core/constants";
import { haversineKm, travelMinutes, type LatLng } from "@/core/eta";
import { buildMenu } from "@/core/menu";
import { buildPodIndex, inReach, type PodIndex } from "@/core/pods";
import { DEFAULT_RULES } from "@/core/rules";
import type { SearchResult } from "@/core/schemas";
import { cityReach, searchCatalogue, type SearchFilters, type SearchUser } from "@/core/search";
import { MIN_DELIVERY_MINUTES } from "@/core/simulator";
import type { Restaurant } from "@/core/catalogue";
import { loadDataset } from "@/server/dataset";

let cat: Catalogue;
let index: PodIndex<Restaurant>;

beforeAll(async () => {
  const ds = await loadDataset();
  cat = catalogueFromDataset(ds.restaurants, ds.dishes);
  index = buildPodIndex([...cat.restaurants.values()], { cell: 8, pod: 7 });
});

const NONE: ReadonlySet<string> = new Set();

function at(city: City, location: LatLng = cat.centroids.get(city)!): SearchUser {
  return { city, diet: "nonveg", allergens: [], untracked: [], location };
}

function search(u: SearchUser, f: SearchFilters = {}): SearchResult {
  return searchCatalogue(cat, u, f, DEFAULT_RULES, NONE, cityReach(index, u.location, u.city, DEFAULT_RULES.deliveryRadiusKm));
}

const dishesOf = (r: SearchResult) => r.results.flatMap((h) => h.matching_dishes);

describe("M2 search: reach and ETA", () => {
  it("search candidates equal inReach for every city centre and an off-centre point", () => {
    for (const city of CITIES) {
      const centre = cat.centroids.get(city)!;
      for (const point of [centre, { lat: centre.lat + 0.1, lng: centre.lng + 0.08 }]) {
        const expected = inReach(index, point, DEFAULT_RULES.deliveryRadiusKm)
          .filter((w) => w.restaurant.city === city && w.restaurant.isOpen)
          .map((w) => w.restaurant.id)
          .sort();
        const u = at(city, point);
        const got = search(u, { limit: 20 }).results.map((h) => h.restaurant_id).sort();
        // Every open restaurant in reach has at least one dish a nonveg user may eat.
        expect(got).toEqual(expected);
      }
    }
  });

  it("dish card eta equals its prep plus the restaurant's travel for every restaurant", () => {
    for (const city of CITIES) {
      for (const hit of search(at(city), { limit: 20 }).results) {
        for (const d of hit.matching_dishes) {
          expect(d.eta_minutes).toBe(Math.max(d.prep_minutes + hit.travel_minutes, MIN_DELIVERY_MINUTES));
        }
      }
      const menu = buildMenu(cat, at(city), [...cat.restaurantsByCity.get(city)!][0]!, DEFAULT_RULES, NONE);
      for (const d of menu.dishes) expect(d.eta_minutes).toBe(Math.max(d.prep_minutes + menu.restaurant.travel_minutes, MIN_DELIVERY_MINUTES));
    }
  });

  it("travel minutes use the exact distance, not the rounded distance_km", () => {
    let differs = 0;
    for (const city of CITIES) {
      const u = at(city);
      for (const r of cat.restaurantsByCity.get(city)!) {
        const card = buildMenu(cat, u, r, DEFAULT_RULES, NONE).restaurant;
        expect(card.travel_minutes).toBe(travelMinutes(haversineKm(u.location, r), DEFAULT_RULES.travelMinutesPerKm));
        if (card.travel_minutes !== travelMinutes(card.distance_km, DEFAULT_RULES.travelMinutesPerKm)) differs += 1;
      }
    }
    expect(differs).toBeGreaterThan(0);
    const r013 = buildMenu(cat, at("Bengaluru"), cat.restaurants.get("R013")!, DEFAULT_RULES, NONE).restaurant;
    expect([r013.distance_km, r013.travel_minutes]).toEqual([8.3, 26]);
  });
});
