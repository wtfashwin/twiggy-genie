// The only place that imports h3-js. Pure: no I/O, never imported by the client or by schema.ts.
import { cellToParent, getHexagonEdgeLengthAvg, gridDisk, isValidCell, latLngToCell } from "h3-js";

import { isLatLng } from "./coords";
import { haversineKm, type LatLng } from "./eta";

/** H3 resolutions: `cell` is the one stored on a profile (neighbourhood size), `pod` is its coarser parent (a pod of nearby users and restaurants). */
export interface PodRes {
  cell: number;
  pod: number;
}

/** O(1). The cell holds about a neighbourhood, never a house, which is why res 9 and finer are not stored. */
export function cellOf(lat: number, lng: number, res: number): string {
  if (!isLatLng(lat, lng)) throw new RangeError("lat and lng must be finite and in range");
  return latLngToCell(lat, lng, res);
}

/** O(1). */
export function podOf(cell: string, podRes: number): string {
  if (!isValidCell(cell)) throw new RangeError(`"${cell}" is not an H3 cell`);
  return cellToParent(cell, podRes);
}

export interface PodIndex {
  res: PodRes;
  byPod: Map<string, Located[]>;
}

type Located = LatLng & { id: string };

/** O(R) time and memory for R restaurants. Built once with the catalogue. */
export function buildPodIndex<T extends Located>(restaurants: readonly T[], res: PodRes): PodIndex & { byPod: Map<string, T[]> } {
  const byPod = new Map<string, T[]>();
  for (const r of restaurants) {
    const pod = podOf(cellOf(r.lat, r.lng, res.cell), res.pod);
    const list = byPod.get(pod);
    if (list) list.push(r);
    else byPod.set(pod, [r]);
  }
  return { res, byPod };
}

/** H3 cell area varies about 2x over the globe (smallest near the 12 icosahedron corners), so the smallest cell's edge is about 0.7 of the average. */
const SMALLEST_EDGE_SHARE = 0.7;

/**
 * Rings of pods that must be searched so no restaurant within `radiusKm` is missed. Each ring step moves the
 * centre by at least 1.5 edge lengths, and a point sits up to one edge length from its own cell's centre, at
 * both ends. Sized for the smallest cell, so it holds anywhere on the globe, not only where we tested. Derived
 * from the radius, never typed in.
 */
export function ringsFor(radiusKm: number, podRes: number): number {
  const edgeKm = SMALLEST_EDGE_SHARE * getHexagonEdgeLengthAvg(podRes, "km");
  return Math.ceil((radiusKm + 2 * edgeKm) / (1.5 * edgeKm));
}

/**
 * Every restaurant within `radiusKm` of the point, nearest first, ranked by exact haversine distance
 * (never by grid distance, which only says which pod). Time O(K^2 + c): the K^2 pods of the disk (K = ringsFor,
 * 469 at 15 km and res 7) plus c candidates in them, whatever the catalogue size. Stopping at the first pod
 * with a hit would miss a nearer restaurant in a neighbouring pod, so the whole disk is always read.
 */
export function inReach<T extends Located>(index: PodIndex & { byPod: Map<string, T[]> }, point: LatLng, radiusKm: number): Array<{ restaurant: T; km: number }> {
  const home = podOf(cellOf(point.lat, point.lng, index.res.cell), index.res.pod);
  const disk = gridDisk(home, ringsFor(radiusKm, index.res.pod));
  const found: Array<{ restaurant: T; km: number }> = [];
  for (const pod of disk) {
    for (const restaurant of index.byPod.get(pod) ?? []) {
      const km = haversineKm(point, restaurant);
      if (km <= radiusKm) found.push({ restaurant, km });
    }
  }
  return found.sort((a, b) => a.km - b.km || a.restaurant.id.localeCompare(b.restaurant.id));
}
