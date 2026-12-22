import type { LatLng } from "./eta";

const NUMBER = String.raw`-?\d+(?:\.\d+)?`;
const PAIR = new RegExp(String.raw`^\s*(${NUMBER})\s*(?:,|\s)\s*(${NUMBER})\s*$`);

/** Five decimals is about one metre: enough for delivery range and ETA, no more precise than a front door. */
export function roundCoord(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}

export function isLatLng(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

/** "12.9716, 77.5946" (comma or spaces) as typed or pasted from a map app; undefined when it is not a valid point. O(n) in the text length. */
export function parseCoords(text: string): LatLng | undefined {
  const match = PAIR.exec(text);
  if (!match) return undefined;
  const lat = Number(match[1]);
  const lng = Number(match[2]);
  return isLatLng(lat, lng) ? { lat, lng } : undefined;
}
