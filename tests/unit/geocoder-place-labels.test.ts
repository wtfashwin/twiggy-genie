import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CITIES } from "@/core/constants";
import { resetConfig } from "@/server/config";
import { resetGeocoder, searchPlaces, type PlaceQuery } from "@/server/services/geocoder";

const [homeCity] = CITIES;

const BOX = { minLat: 12.7, maxLat: 13.2, minLng: 77.4, maxLng: 77.8 };
const query = (over: Partial<PlaceQuery> = {}): PlaceQuery => ({ q: "Somewhere", city: homeCity, centre: { lat: 12.97, lng: 77.59 }, box: BOX, ...over });
const inside = { lat: (BOX.minLat + BOX.maxLat) / 2, lng: (BOX.minLng + BOX.maxLng) / 2 };

const place = (properties: Record<string, string>) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [inside.lng, inside.lat] },
  properties: { type: "locality", ...properties },
});
const answer = (features: unknown[]) => new Response(JSON.stringify({ features }));

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
  resetConfig();
  resetGeocoder();
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetConfig();
});

describe("labels built from what the provider knows about a place", () => {
  it("names the place, its locality and the searched city when the provider gives no district or city", async () => {
    vi.mocked(fetch).mockResolvedValue(answer([place({ name: "Corner Park", locality: "Old Quarter" })]));
    const q = query();
    const { results } = await searchPlaces(q);
    expect(results).toHaveLength(1);
    expect(results[0]!.label).toBe(["Corner Park", "Old Quarter", q.city].join(", "));
  });

  it("prefers the district over the locality and the provider's city over the searched one", async () => {
    vi.mocked(fetch).mockResolvedValue(answer([place({ name: "Corner Park", district: "North District", locality: "Old Quarter", city: "Elsewhere" })]));
    const { results } = await searchPlaces(query());
    expect(results[0]!.label).toBe("Corner Park, North District, Elsewhere");
  });

  it("does not repeat a part that appears twice", async () => {
    vi.mocked(fetch).mockResolvedValue(answer([place({ name: homeCity, city: homeCity })]));
    const { results } = await searchPlaces(query({ city: homeCity }));
    expect(results[0]!.label).toBe(homeCity);
  });
});

describe("an answer with no body", () => {
  it("counts as the provider being unavailable, not as 'nothing found'", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 200 }));
    expect(await searchPlaces(query())).toEqual({ results: [], providerOk: false });
  });
});
