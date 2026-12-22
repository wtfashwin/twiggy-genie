import { MIN_DELIVERY_MINUTES } from "./simulator";

export interface LatLng {
  lat: number;
  lng: number;
}

const EARTH_DIAMETER_KM = 12742;

export function haversineKm(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return EARTH_DIAMETER_KM * Math.asin(Math.sqrt(h));
}

/** The restaurant delivers to this user: same city and within the delivery radius. */
export function deliversTo(user: { city: string; location: LatLng }, restaurant: LatLng & { city: string }, radiusKm: number): boolean {
  return restaurant.city === user.city && haversineKm(user.location, restaurant) <= radiusKm;
}

export function travelMinutes(distanceKm: number, minutesPerKm: number): number {
  return Math.ceil(distanceKm * minutesPerKm);
}

export interface EtaBreakdown {
  /** Longest prep time among the items: kitchens cook items in parallel. */
  prepMinutes: number;
  travelMinutes: number;
  totalMinutes: number;
  distanceKm: number;
}

/** Delivery ETA = prep time + distance-based travel time, floored so every lifecycle state gets a minute. One function for search, preview and tracking. */
export function computeEta(prepMinutes: readonly number[], from: LatLng, to: LatLng, minutesPerKm: number): EtaBreakdown {
  const prep = prepMinutes.length > 0 ? Math.max(...prepMinutes) : 0;
  const distance = haversineKm(from, to);
  const travel = travelMinutes(distance, minutesPerKm);
  return {
    prepMinutes: prep,
    travelMinutes: travel,
    totalMinutes: Math.max(prep + travel, MIN_DELIVERY_MINUTES),
    distanceKm: Math.round(distance * 10) / 10,
  };
}
