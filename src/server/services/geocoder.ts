import * as z from "zod";

import type { City } from "@/core/constants";
import type { LatLng } from "@/core/eta";
import { cleanLabel } from "@/core/sanitize";
import { getConfig } from "@/server/config";

/** A bounding box in degrees. */
export interface Box {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

export interface PlaceQuery {
  q: string;
  city: City;
  centre: LatLng;
  /** Where results must fall: the city's restaurants plus the delivery radius. Computed from data by the caller. */
  box: Box;
}

export interface Place {
  label: string;
  lat: number;
  lng: number;
}

export interface PlaceSearch {
  results: Place[];
  /** False when the provider is off, down, slow or throttled: a normal outcome, shown as "search is unavailable". */
  providerOk: boolean;
}

const MAX_RESULTS = 5;
const CACHE_MAX = 500;
const MAX_BODY_CHARS = 100_000;
const BREAKER_FAILURES = 3;
const BREAKER_WINDOW_MS = 60_000;
/** Areas before single places: the user is naming a neighbourhood far more often than a building. */
const TYPE_RANK: Record<string, number> = { locality: 0, district: 0, suburb: 0, city: 0, house: 1 };

const Answer = z.object({ features: z.array(z.unknown()) });
// One malformed feature is skipped, not a reason to drop the others.
const Feature = z.object({
  geometry: z.object({ coordinates: z.tuple([z.number(), z.number()]) }),
  properties: z.object({ name: z.string(), type: z.string(), district: z.string().optional(), locality: z.string().optional(), city: z.string().optional() }),
});

// Per instance and best effort: a hint to save calls, never something correctness depends on.
const cache = new Map<string, { until: number; search: PlaceSearch }>();
let failures: number[] = [];
let breakerOpenUntil = 0;

export function resetGeocoder(): void {
  cache.clear();
  failures = [];
  breakerOpenUntil = 0;
}

const DOWN: PlaceSearch = { results: [], providerOk: false };

function noteFailure(now: number): PlaceSearch {
  failures = [...failures.filter((t) => now - t < BREAKER_WINDOW_MS), now];
  if (failures.length >= BREAKER_FAILURES) breakerOpenUntil = now + BREAKER_WINDOW_MS;
  return DOWN;
}

function parse(body: unknown, query: PlaceQuery): Place[] {
  const parsed = Answer.safeParse(body);
  if (!parsed.success) throw new Error("unexpected shape");
  const { box } = query;
  const found = parsed.data.features.flatMap((raw) => {
    const feature = Feature.safeParse(raw);
    const rank = feature.success ? TYPE_RANK[feature.data.properties.type] : undefined;
    if (!feature.success || rank === undefined) return [];
    const { geometry, properties: p } = feature.data;
    const [lng, lat] = geometry.coordinates;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < box.minLat || lat > box.maxLat || lng < box.minLng || lng > box.maxLng) return [];
    const parts = [p.name, p.district ?? p.locality, p.city ?? query.city].filter((x, i, all): x is string => !!x && all.indexOf(x) === i);
    return [{ rank, place: { label: cleanLabel(parts.join(", ")), lat, lng } }];
  });
  // Array.prototype.sort is stable, so Photon's own relevance order holds within a rank.
  const sorted = found.sort((a, b) => a.rank - b.rank).map((f) => f.place);
  const seen = new Set<string>();
  return sorted.filter((p) => !seen.has(p.label.toLowerCase()) && seen.add(p.label.toLowerCase())).slice(0, MAX_RESULTS);
}

/** The body as text, or null when it is longer than MAX_BODY_CHARS. Stops reading at the cap, so memory stays bounded. */
async function readCapped(res: Response): Promise<string | null> {
  const declared = Number(res.headers.get("content-length"));
  if (declared > MAX_BODY_CHARS * 4) return null; // up to 4 bytes per character
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    text += decoder.decode(value, { stream: true });
    if (text.length > MAX_BODY_CHARS) {
      await reader.cancel();
      return null;
    }
  }
}

const keyOf = (q: string, city: City) => `${q.trim().toLowerCase()}|${city}`;

/** True when searchPlaces would answer from memory, so the caller need not spend shared provider quota. O(1). */
export function isCached(q: string, city: City): boolean {
  const hit = cache.get(keyOf(q, city));
  return !!hit && hit.until > Date.now();
}

/**
 * One Photon request per call, submit-triggered by the caller. Sends the query text, the city box and a generic
 * user agent: never a user id, email or profile. At most one provider call per distinct (text, city) per day,
 * stops calling for a minute after 3 failures in a minute. O(1) apart from the network call.
 */
export async function searchPlaces(query: PlaceQuery): Promise<PlaceSearch> {
  const { geocoder } = getConfig();
  if (!geocoder.url) return DOWN;
  const now = Date.now();
  const key = keyOf(query.q, query.city);
  const hit = cache.get(key);
  if (hit && hit.until > now) {
    cache.delete(key);
    cache.set(key, hit); // most recently used last
    return hit.search;
  }
  if (now < breakerOpenUntil) return DOWN;

  const url = new URL(geocoder.url);
  const { box, centre } = query;
  url.search = new URLSearchParams({
    q: query.q.trim(),
    limit: String(MAX_RESULTS),
    lang: "en",
    lat: String(centre.lat),
    lon: String(centre.lng),
    bbox: [box.minLng, box.minLat, box.maxLng, box.maxLat].join(","),
  }).toString();
  try {
    const res = await fetch(url, { headers: { "user-agent": geocoder.userAgent }, signal: AbortSignal.timeout(geocoder.timeoutMs) });
    if (!res.ok) return noteFailure(now);
    const text = await readCapped(res);
    if (text === null) return noteFailure(now);
    const results = parse(JSON.parse(text), query);
    const search = { results, providerOk: true };
    // Only an empty answer gets the short "nothing found" memory; a real answer is kept for the full TTL.
    const ttl = results.length > 0 ? geocoder.cacheTtlMs : geocoder.negativeCacheTtlMs;
    if (ttl > 0) {
      cache.set(key, { until: now + ttl, search });
      if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
    }
    return search;
  } catch {
    return noteFailure(now);
  }
}
