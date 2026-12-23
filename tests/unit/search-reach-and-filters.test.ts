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

describe("search: same-city reach", () => {
  it("cityReach drops a restaurant of another city even when it is a few km away", () => {
    const home = cat.centroids.get("Bengaluru")!;
    const near = { id: "T1", lat: home.lat + 0.01, lng: home.lng, city: "Bengaluru" } as unknown as Restaurant;
    const nextDoor = { id: "T2", lat: home.lat + 0.02, lng: home.lng, city: "Mumbai" } as unknown as Restaurant;
    const tiny = buildPodIndex([near, nextDoor], { cell: 8, pod: 7 });
    expect(inReach(tiny, home, 15).map((w) => w.restaurant.id)).toEqual(["T1", "T2"]);
    expect(cityReach(tiny, home, "Bengaluru", 15).map((w) => w.restaurant.id)).toEqual(["T1"]);
  });
});

describe("search: reach and ETA", () => {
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

describe("search: filters, cards and notes", () => {
  const BLR = () => at("Bengaluru");
  const cards = (r: SearchResult) => r.results;

  it("every filter alone and in pairs keeps only matching dishes", () => {
    const filters: SearchFilters[] = [
      { cuisine: "South Indian" },
      { veg: true },
      { max_price: 200 },
      { min_rating: 4 },
      { max_eta_minutes: 35 },
      { max_price_band: 2 },
      { min_spice: 3 },
      { max_spice: 1 },
    ];
    const holds = (f: SearchFilters, r: SearchResult) => {
      for (const h of cards(r)) {
        if (f.cuisine) expect(h.cuisine).toBe(f.cuisine);
        if (f.min_rating !== undefined) expect(h.rating).toBeGreaterThanOrEqual(f.min_rating);
        if (f.max_price_band !== undefined) expect(h.price_band).toBeLessThanOrEqual(f.max_price_band);
        for (const d of h.matching_dishes) {
          if (f.veg) expect(d.veg_type).toBe("veg");
          if (f.max_price !== undefined) expect(d.price_inr).toBeLessThanOrEqual(f.max_price);
          if (f.max_eta_minutes !== undefined) expect(d.eta_minutes).toBeLessThanOrEqual(f.max_eta_minutes);
          if (f.min_spice !== undefined) expect(d.spice_level).toBeGreaterThanOrEqual(f.min_spice);
          if (f.max_spice !== undefined) expect(d.spice_level).toBeLessThanOrEqual(f.max_spice);
        }
      }
    };
    let nonEmpty = 0;
    for (let i = 0; i < filters.length; i++) {
      const a = search(BLR(), { ...filters[i], limit: 20 });
      holds(filters[i]!, a);
      nonEmpty += a.results.length > 0 ? 1 : 0;
      for (let j = i + 1; j < filters.length; j++) {
        const f = { ...filters[i], ...filters[j], limit: 20 };
        const r = search(BLR(), f);
        holds(f, r);
        nonEmpty += r.results.length > 0 ? 1 : 0;
      }
    }
    expect(nonEmpty).toBeGreaterThan(20);
  });

  it("veg=false equals no veg filter, and veg=true never lists an egg dish", () => {
    const u = BLR();
    expect(search(u, { veg: false, limit: 20 })).toEqual(search(u, { limit: 20 }));
    const veg = search(u, { veg: true, limit: 20 });
    const dishes = dishesOf(veg);
    expect(dishes.length).toBeGreaterThan(0);
    expect(dishes.every((d) => d.veg_type === "veg")).toBe(true);
    expect(dishesOf(search(u, { limit: 20 })).some((d) => d.veg_type === "egg")).toBe(true);
  });

  it("max_price_band keeps restaurants at or under the band and every card has price_band", () => {
    const all = search(BLR(), { limit: 20 });
    expect(all.results.every((h) => [1, 2, 3, 4].includes(h.price_band))).toBe(true);
    const bands = new Set(all.results.map((h) => h.price_band));
    expect(bands.size).toBeGreaterThan(1);
    for (const band of [1, 2, 3]) {
      const r = search(BLR(), { max_price_band: band, limit: 20 });
      expect(r.results.length).toBeGreaterThan(0);
      expect(r.results.every((h) => h.price_band <= band)).toBe(true);
      expect(r.results.length).toBe(all.results.filter((h) => h.price_band <= band).length);
    }
  });

  it("an unknown cuisine note lists the cuisines of the user's city", () => {
    const r = search(BLR(), { cuisine: "Italian" });
    const cuisines = [...new Set(cat.restaurantsByCity.get("Bengaluru")!.map((x) => x.cuisine))].sort();
    expect(r.notes).toContain(`Twiggy has no "Italian" cuisine in Bengaluru. Cuisines here: ${cuisines.join(", ")}.`);
    expect(search(BLR(), { cuisine: "Biryani" }).notes.filter((n) => n.includes("no \"Biryani\" cuisine"))).toEqual([]);
  });

  it("a known cuisine the city has no restaurant for says which cuisines the city has", () => {
    const here = [...new Set(cat.restaurantsByCity.get("Bengaluru")!.map((x) => x.cuisine))].sort();
    const missing = (["Biryani", "Seafood"] as const).filter((c) => !here.includes(c));
    expect(missing.length).toBeGreaterThan(0);
    for (const cuisine of missing) {
      const r = search(BLR(), { cuisine });
      expect(r.results).toEqual([]);
      expect(r.notes).toContain(`Twiggy has no ${cuisine} restaurant in Bengaluru. Cuisines here: ${here.join(", ")}.`);
    }
    const present = search(BLR(), { cuisine: here[0] });
    expect(present.notes.filter((n) => n.includes("Cuisines here"))).toEqual([]);
  });

  it("more matches than the limit give one note with the count", () => {
    const full = search(BLR(), { limit: 20 }).results.length;
    expect(full).toBeGreaterThan(3);
    const r = search(BLR(), { limit: 3 });
    expect(r.results.length).toBe(3);
    expect(r.notes.filter((n) => n.includes("more restaurant"))).toEqual([`${full - 3} more restaurants match. Raise limit (up to 20) to see them.`]);
    expect(search(BLR(), { limit: 20 }).notes.some((n) => n.includes("more restaurant"))).toBe(false);
  });

  it("equal results keep restaurant id order", () => {
    for (const sort of ["relevance", "rating", "price", "eta"] as const) {
      const u = BLR();
      const reach = cityReach(index, u.location, u.city, DEFAULT_RULES.deliveryRadiusKm);
      const a = searchCatalogue(cat, u, { sort, limit: 20 }, DEFAULT_RULES, NONE, reach);
      const b = searchCatalogue(cat, u, { sort, limit: 20 }, DEFAULT_RULES, NONE, [...reach].reverse());
      expect(b.results.map((h) => h.restaurant_id)).toEqual(a.results.map((h) => h.restaurant_id));
      expect(b.results.map((h) => h.matching_dishes.map((d) => d.dish_id))).toEqual(a.results.map((h) => h.matching_dishes.map((d) => d.dish_id)));
    }
  });

  it("a closed restaurant in a cuisine search adds a count note and is not listed", () => {
    const closed = [...cat.restaurantsByCity.get("Bengaluru")!].filter((r) => !r.isOpen);
    expect(closed.length).toBeGreaterThan(0);
    const c = closed[0]!;
    const r = search(BLR(), { cuisine: c.cuisine, limit: 20 });
    expect(r.results.some((h) => h.restaurant_id === c.id)).toBe(false);
    const inReachClosed = closed.filter((x) => x.cuisine === c.cuisine).length;
    const n = inReachClosed;
    expect(r.notes).toContain(`${n} matching closed restaurant${n === 1 ? " was" : "s were"} left out because closed restaurants cannot take orders. Search by restaurant name to see ${n === 1 ? "it" : "them"}.`);
    // A filter the closed restaurant fails is not counted: nothing is that cheap.
    expect(search(BLR(), { cuisine: c.cuisine, max_price: 1 }).notes.some((n) => n.includes("closed restaurant"))).toBe(false);
  });

  it("is_open true with open_hours outside the current hour still has can_order true", () => {
    const odd = [...cat.restaurants.values()].filter((r) => r.isOpen && r.openHours === "18:00-02:00");
    expect(odd.length).toBeGreaterThan(0);
    for (const r of odd) {
      const card = buildMenu(cat, at(r.city), r, DEFAULT_RULES, NONE).restaurant;
      expect(card.is_open).toBe(true);
      expect(card.can_order).toBe(true);
    }
  });
});
