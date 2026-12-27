import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CITIES } from "@/core/constants";
import { clearWeatherCache, currentWeather } from "@/server/services/weather";

const [homeCity] = CITIES;

beforeEach(() => {
  clearWeatherCache();
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

describe("currentWeather with a reply that has no readings", () => {
  it("is undefined when the reply has no current block, so suggestions fall back to time of day", async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json({}));
    expect(await currentWeather(homeCity, 0)).toBeUndefined();
  });

  it("is undefined when a reading is not a number", async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json({ current: { temperature_2m: "warm", precipitation: 0, weather_code: 1 } }));
    expect(await currentWeather(homeCity, 0)).toBeUndefined();
  });
});
