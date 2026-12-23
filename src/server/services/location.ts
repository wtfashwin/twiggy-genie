import * as z from "zod";

import type { City } from "@/core/constants";
import { ADDRESS_LINE_MAX } from "@/core/constants";
import { outOfAreaMessage } from "@/core/out-of-area";
import { roundCoord } from "@/core/coords";
import { haversineKm, type LatLng } from "@/core/eta";
import { buildPodIndex, cellOf, inReach, podOf, type PodIndex } from "@/core/pods";
import { cleanLabel } from "@/core/sanitize";
import { cityReach, dishEta, type ReachList } from "@/core/search";
import type { Catalogue, Restaurant } from "@/core/catalogue";
import { getConfig } from "@/server/config";
import { DomainError } from "@/server/errors";

import { getCatalogue } from "./catalogue";
import { searchPlaces, type Box, type PlaceSearch } from "./geocoder";

const lat = z.number().min(-90).max(90);
const lng = z.number().min(-180).max(180);

/**
 * How the delivery point was chosen. "centre" is the default and needs nothing. The others carry a point:
 * a GPS fix, coordinates the user pasted, or a place picked from search (with its name).
 */
export const LocationInput = z.discriminatedUnion("source", [
  z.object({ source: z.literal("centre") }),
  z.object({ source: z.literal("gps"), lat, lng }),
  z.object({ source: z.literal("pasted"), lat, lng }),
  z.object({ source: z.literal("search"), lat, lng, label: z.string().trim().min(1).max(200) }),
]);
export type LocationInput = z.infer<typeof LocationInput>;

export const AddressLineInput = z
  .string()
  .max(ADDRESS_LINE_MAX)
  .refine((v) => !/[<>]/.test(v), "Leave out the < and > characters.");

export interface ResolvedLocation {
  lat: number;
  lng: number;
  city: City;
  label: string;
  addressLine?: string;
  h3Cell: string;
}

export interface Reach {
  /** The city of the nearest restaurant within the delivery radius: the city `deliversTo` will require. */
  city: City;
  /** Restaurants of `city` within the radius, nearest first. */
  restaurants: Array<{ restaurant: Restaurant; km: number }>;
}

interface Pods {
  cat: Catalogue;
  res: string;
  index: PodIndex<Restaurant>;
}
let pods: Pods | undefined;

/** The pod index for the current catalogue and resolutions. Built once (O(R)) and reused until either changes. */
async function podIndex(): Promise<Pods> {
  const cat = await getCatalogue();
  const { cellRes, podRes } = getConfig().location;
  const res = `${cellRes}/${podRes}`;
  if (pods?.cat !== cat || pods.res !== res) pods = { cat, res, index: buildPodIndex([...cat.restaurants.values()], { cell: cellRes, pod: podRes }) };
  return pods;
}

/** Restaurants that deliver to the point, or undefined when none is within the radius of any served city. */
async function reachOf(point: LatLng): Promise<Reach | undefined> {
  const { index } = await podIndex();
  const within = inReach(index, point, getConfig().rules.deliveryRadiusKm);
  const nearest = within[0];
  return nearest && { city: nearest.restaurant.city, restaurants: within.filter((w) => w.restaurant.city === nearest.restaurant.city) };
}

function outOfArea(cat: Catalogue, point: LatLng): DomainError {
  // The rare rejected request: one O(R) scan, R = 120, for the honest "nearest is ..." message.
  let best: { restaurant: Restaurant; km: number } | undefined;
  for (const restaurant of cat.restaurants.values()) {
    const km = haversineKm(point, restaurant);
    if (!best || km < best.km) best = { restaurant, km };
  }
  const { city } = best!.restaurant;
  const km = Math.ceil(best!.km); // up, so "15 km away" never sits beside "we deliver within 15 km"
  const radiusKm = getConfig().rules.deliveryRadiusKm;
  return new DomainError("OUT_OF_DELIVERY_AREA", outOfAreaMessage({ city, distanceKm: km, radiusKm }), {
    details: { nearest_city: city, distance_km: km, delivery_radius_km: radiusKm },
  });
}

const cleanAddressLine = (line: string | undefined) => (line === undefined ? undefined : cleanLabel(line, ADDRESS_LINE_MAX) || undefined);

/** A profile save that names no new location keeps the saved point; a new address line replaces the old one, an empty one clears it. */
export function keepLocation(saved: { lat: number; lng: number; city: City; addressLabel: string; addressLine: string | null }, addressLine?: string): ResolvedLocation {
  return {
    lat: saved.lat,
    lng: saved.lng,
    city: saved.city,
    label: saved.addressLabel,
    addressLine: addressLine === undefined ? (saved.addressLine ?? undefined) : cleanAddressLine(addressLine),
    h3Cell: cellOf(saved.lat, saved.lng, getConfig().location.cellRes),
  };
}

/**
 * The one entry for "where do we deliver". A centre needs no checks and never fails. A point (GPS, pasted, picked)
 * must be within the delivery radius of some restaurant, or the request fails with OUT_OF_DELIVERY_AREA (422);
 * distance only, never opening hours. When the point lies in another served city than `city`, the point wins.
 * Coordinates are rounded to five decimals before anything uses them.
 */
export async function resolveLocation(input: LocationInput, city: City, addressLine?: string): Promise<ResolvedLocation> {
  const cat = await getCatalogue();
  const { cellRes } = getConfig().location;
  const line = cleanAddressLine(addressLine);
  if (input.source === "centre") {
    const centre = cat.centroids.get(city)!;
    return { lat: roundCoord(centre.lat), lng: roundCoord(centre.lng), city, label: `${city} city centre`, addressLine: line, h3Cell: cellOf(centre.lat, centre.lng, cellRes) };
  }
  const point = { lat: roundCoord(input.lat), lng: roundCoord(input.lng) };
  const reach = await reachOf(point);
  if (!reach) throw outOfArea(cat, point);
  const pinned = `${input.source === "gps" ? "Current" : "Pinned"} location, ${reach.city}`;
  // A picked name made only of invisible characters cleans to "", which would leave the user with a blank label.
  const label = (input.source === "search" && cleanLabel(input.label)) || pinned;
  return { ...point, city: reach.city, label, addressLine: line, h3Cell: cellOf(point.lat, point.lng, cellRes) };
}

export interface ReachSummary {
  restaurants_in_reach: number;
  nearest_restaurant?: { name: string; distance_km: number };
  fastest_eta_min?: number;
}

const tenth = (km: number) => Math.round(km * 10) / 10;

/**
 * What delivers to a point, for the live "18 restaurants deliver here" line and the profile. Counts and names every
 * restaurant of `city` in reach, whether open or not; the ETA is the quickest single dish of an open one, from the
 * same `dishEta` the search uses. O(reach restaurants x their dishes): about 20 x 25.
 */
async function summarise(point: LatLng, city: City): Promise<ReachSummary> {
  const { cat, index } = await podIndex();
  const { rules } = getConfig();
  const reach = cityReach(index, point, city, rules.deliveryRadiusKm);
  const etas = reach
    .filter((w) => w.restaurant.isOpen)
    .flatMap((w) => (cat.dishesByRestaurant.get(w.restaurant.id) ?? []).map((d) => dishEta(d.prepMinutes, w.km, rules)));
  const nearest = reach[0];
  return {
    restaurants_in_reach: reach.length,
    ...(nearest ? { nearest_restaurant: { name: nearest.restaurant.name, distance_km: tenth(nearest.km) } } : {}),
    ...(etas.length > 0 ? { fastest_eta_min: Math.min(...etas) } : {}),
  };
}

/** Restaurants of `city` within the delivery radius of the point, nearest first: the same list the profile and the location checks use. */
export async function reachInCity(point: LatLng, city: City): Promise<ReachList> {
  const { index } = await podIndex();
  return cityReach(index, point, city, getConfig().rules.deliveryRadiusKm);
}

/** True when the saved point is the sample address in the middle of the city (the default), not a place the user chose. */
export async function isCentreDefault(point: LatLng, city: City): Promise<boolean> {
  const centre = (await getCatalogue()).centroids.get(city)!;
  return point.lat === roundCoord(centre.lat) && point.lng === roundCoord(centre.lng);
}

/** The profile's pod: its cell (computed from the coordinates, so it never waits on the backfill) and what is in reach. */
export async function podView(point: LatLng, city: City): Promise<ReachSummary & { cell: string }> {
  const { cellRes, podRes } = getConfig().location;
  return { cell: podOf(cellOf(point.lat, point.lng, cellRes), podRes), ...(await summarise(point, city)) };
}

export type Resolved =
  | { serviceable: true; city: City; restaurants_in_reach: number; nearest_restaurant?: { name: string; distance_km: number }; fastest_eta_min?: number }
  | { serviceable: false; nearest_city: City; distance_km: number; delivery_radius_km: number };

/** POST /api/location/resolve: memory only, no database and no third party. */
export async function describePoint(raw: LatLng): Promise<Resolved> {
  const point = { lat: roundCoord(raw.lat), lng: roundCoord(raw.lng) };
  const reach = await reachOf(point);
  if (!reach) {
    const { details } = outOfArea(await getCatalogue(), point);
    return { serviceable: false, nearest_city: details.nearest_city as City, distance_km: details.distance_km as number, delivery_radius_km: details.delivery_radius_km as number };
  }
  return { serviceable: true, city: reach.city, ...(await summarise(point, reach.city)) };
}

/** The city's restaurants, widened by the delivery radius: where a typed place may fall. */
function cityBox(cat: Catalogue, city: City): Box {
  const list = cat.restaurantsByCity.get(city)!;
  const { deliveryRadiusKm } = getConfig().rules;
  const dLat = deliveryRadiusKm / 111.2;
  const centre = cat.centroids.get(city)!;
  const dLng = deliveryRadiusKm / (111.2 * Math.cos((centre.lat * Math.PI) / 180));
  return {
    minLat: Math.min(...list.map((r) => r.lat)) - dLat,
    maxLat: Math.max(...list.map((r) => r.lat)) + dLat,
    minLng: Math.min(...list.map((r) => r.lng)) - dLng,
    maxLng: Math.max(...list.map((r) => r.lng)) + dLng,
  };
}

export async function searchArea(q: string, city: City): Promise<PlaceSearch> {
  const cat = await getCatalogue();
  return searchPlaces({ q, city, centre: cat.centroids.get(city)!, box: cityBox(cat, city) });
}
