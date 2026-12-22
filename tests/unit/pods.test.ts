import { cellToLatLng, getPentagons } from "h3-js";
import { beforeAll, describe, expect, it } from "vitest";

import { catalogueFromDataset } from "@/core/catalogue";
import { haversineKm, type LatLng } from "@/core/eta";
import { buildPodIndex, cellOf, inReach, podOf, ringsFor, type PodRes } from "@/core/pods";
import { loadDataset } from "@/server/dataset";

const RADIUS_KM = 15;
const RES: PodRes = { cell: 8, pod: 7 };

/** Small deterministic generator so a failure reproduces. */
function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

interface Place extends LatLng {
  id: string;
}

const bruteForce = (places: Place[], p: LatLng, radiusKm: number) =>
  places
    .map((r) => ({ id: r.id, km: haversineKm(p, r) }))
    .filter((x) => x.km <= radiusKm)
    .sort((a, b) => a.km - b.km || a.id.localeCompare(b.id));

const viaIndex = (places: Place[], res: PodRes, p: LatLng, radiusKm: number) => {
  const index = buildPodIndex(places, res);
  return inReach(index, p, radiusKm).map((x) => ({ id: x.restaurant.id, km: x.km }));
};

let restaurants: Place[] = [];
beforeAll(async () => {
  const cat = catalogueFromDataset((await loadDataset()).restaurants, []);
  restaurants = [...cat.restaurants.values()].map((r) => ({ id: r.id, lat: r.lat, lng: r.lng }));
});

describe("pod ring search against brute force", () => {
  it("returns exactly the restaurants a full scan finds, in the same order, for 1000 points per city", async () => {
    const cat = catalogueFromDataset((await loadDataset()).restaurants, []);
    const index = buildPodIndex(restaurants, RES);
    const next = rng(7);
    for (const [city, list] of cat.restaurantsByCity) {
      const centre = cat.centroids.get(city)!;
      for (let i = 0; i < 1000; i++) {
        let p: LatLng;
        const kind = i % 4;
        if (kind === 0) {
          // 14 km out in a random direction: the edge of the radius, where a missing ring shows first.
          const bearing = next() * 2 * Math.PI;
          p = { lat: centre.lat + (14 / 111.2) * Math.cos(bearing), lng: centre.lng + (14 / (111.2 * Math.cos((centre.lat * Math.PI) / 180))) * Math.sin(bearing) };
        } else if (kind === 1) {
          // Midway between two restaurants: near-ties between the nearest two.
          const [a, b] = [list[Math.floor(next() * list.length)]!, list[Math.floor(next() * list.length)]!];
          p = { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
        } else {
          p = { lat: centre.lat + (next() - 0.5) * 0.5, lng: centre.lng + (next() - 0.5) * 0.5 };
        }
        const got = inReach(index, p, RADIUS_KM).map((x) => ({ id: x.restaurant.id, km: x.km }));
        expect(got, `${city} point ${i} at ${p.lat},${p.lng}`).toEqual(bruteForce(restaurants, p, RADIUS_KM));
      }
    }
  });

  it.each([
    [{ cell: 8, pod: 7 }, 15],
    [{ cell: 9, pod: 6 }, 15],
    [{ cell: 7, pod: 5 }, 15],
    [{ cell: 8, pod: 8 }, 3],
    [{ cell: 8, pod: 7 }, 40],
  ])("agrees on a dense synthetic catalogue at resolution %j and radius %d km", (res, radius) => {
    const next = rng(res.cell * 31 + res.pod + radius);
    const places: Place[] = Array.from({ length: 1500 }, (_, i) => ({ id: `r${i}`, lat: 12 + next() * 0.7, lng: 77 + next() * 0.7 }));
    const index = buildPodIndex(places, res);
    for (let i = 0; i < 300; i++) {
      const p = { lat: 11.8 + next() * 1.1, lng: 76.8 + next() * 1.1 };
      expect(inReach(index, p, radius).map((x) => ({ id: x.restaurant.id, km: x.km })), `point ${i}`).toEqual(bruteForce(places, p, radius));
    }
  });

  it("works at a pentagon cell and near an icosahedron corner, where cells are smallest", () => {
    const pentagon = getPentagons(RES.pod)[0]!;
    const [clat, clng] = cellToLatLng(pentagon);
    const next = rng(99);
    const places: Place[] = Array.from({ length: 800 }, (_, i) => ({ id: `p${i}`, lat: clat + (next() - 0.5) * 0.5, lng: clng + (next() - 0.5) * 0.5 }));
    const index = buildPodIndex(places, RES);
    for (let i = 0; i < 600; i++) {
      const p = { lat: clat + (next() - 0.5) * 0.8, lng: clng + (next() - 0.5) * 0.8 };
      expect(inReach(index, p, RADIUS_KM).map((x) => ({ id: x.restaurant.id, km: x.km }))).toEqual(bruteForce(places, p, RADIUS_KM));
    }
  });

  it("finds nothing for a point far from every restaurant", () => {
    expect(viaIndex(restaurants, RES, { lat: 28.6, lng: 20 }, RADIUS_KM)).toEqual([]);
  });
});

describe("ringsFor", () => {
  it("grows with the radius and with a finer pod resolution, and is derived from the cell size", () => {
    expect(ringsFor(15, 7)).toBe(12);
    expect(ringsFor(30, 7)).toBeGreaterThan(ringsFor(15, 7));
    expect(ringsFor(15, 8)).toBeGreaterThan(ringsFor(15, 7));
    expect(ringsFor(0.5, 7)).toBeGreaterThanOrEqual(1);
  });
});

describe("cellOf and podOf", () => {
  it("gives a stable res-8 cell, and a pod that is its parent", () => {
    const cell = cellOf(12.9716, 77.5946, 8);
    expect(cell).toBe("8860145b49fffff");
    expect(cell).toMatch(/^[0-9a-f]{15}$/);
    expect(podOf(cell, 7)).toBe("8760145b4ffffff");
    expect(podOf(cell, 7)).toBe(podOf(cellOf(12.9719, 77.5947, 8), 7));
  });

  it("rejects non-finite and out-of-range input and cells that are not cells", () => {
    for (const [lat, lng] of [[NaN, 1], [1, Infinity], [91, 0], [0, 181]] as const) expect(() => cellOf(lat, lng, 8)).toThrow(RangeError);
    expect(() => podOf("zzz", 7)).toThrow(RangeError);
  });
});
