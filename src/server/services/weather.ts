import { CITY_COORDS } from "@/core/cities";
import type { City } from "@/core/constants";
import { classifyWeather, type Weather } from "@/core/suggest";

const TIMEOUT_MS = 1500;
const HIT_TTL_MS = 30 * 60_000;
// A failure is remembered briefly so a down API costs one slow call per city, not one per request.
const MISS_TTL_MS = 2 * 60_000;

const cache = new Map<City, { at: number; weather: Weather | undefined }>();
// Concurrent first calls for a city share one fetch.
const inFlight = new Map<City, Promise<Weather | undefined>>();

/** Current weather bucket for a city from Open-Meteo (free, no key); undefined on any failure. */
export function currentWeather(city: City, now = Date.now()): Promise<Weather | undefined> {
  const hit = cache.get(city);
  if (hit && now - hit.at < (hit.weather ? HIT_TTL_MS : MISS_TTL_MS)) return Promise.resolve(hit.weather);
  let pending = inFlight.get(city);
  if (!pending) {
    pending = fetchWeather(city).then((weather) => {
      cache.set(city, { at: now, weather });
      return weather;
    }).finally(() => inFlight.delete(city));
    inFlight.set(city, pending);
  }
  return pending;
}

async function fetchWeather(city: City): Promise<Weather | undefined> {
  let weather: Weather | undefined;
  try {
    const { lat, lng } = CITY_COORDS[city];
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,precipitation,weather_code`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      const { current } = (await res.json()) as { current?: { temperature_2m?: unknown; precipitation?: unknown; weather_code?: unknown } };
      const { temperature_2m: t, precipitation: p, weather_code: c } = current ?? {};
      if (typeof t === "number" && typeof p === "number" && typeof c === "number") weather = classifyWeather(t, p, c);
    }
  } catch {
    // Offline, slow or malformed: suggestions fall back to time of day.
  }
  return weather;
}

export function clearWeatherCache(): void {
  cache.clear();
  inFlight.clear();
}
