import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { classifyWeather } from "@/core/suggest";
import { clearWeatherCache, currentWeather } from "@/server/services/weather";

const reply = (current: unknown, ok = true) => Promise.resolve({ ok, json: () => Promise.resolve({ current }) } as Response);
const sunny = { temperature_2m: 26, precipitation: 0, weather_code: 1 };

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  clearWeatherCache();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("classifyWeather", () => {
  it.each([
    [26, 0, 1, "pleasant"],
    [26, 0.5, 1, "rain"],
    [26, 0, 61, "rain"],
    [26, 0, 81, "rain"],
    [26, 0, 95, "rain"],
    [26, 0, 45, "pleasant"],
    [33, 0, 0, "hot"],
    [31.9, 0, 0, "pleasant"],
    [18, 0, 0, "cold"],
    [18.1, 0, 0, "pleasant"],
    [35, 2, 63, "rain"],
  ] as const)("%i C, %f mm, code %i is %s", (t, p, c, want) => {
    expect(classifyWeather(t, p, c)).toBe(want);
  });
});

describe("currentWeather", () => {
  it("shares one fetch between concurrent callers", async () => {
    fetchMock.mockImplementation(() => reply(sunny));
    expect(await Promise.all([currentWeather("Pune", 0), currentWeather("Pune", 0), currentWeather("Pune", 0)])).toEqual(["pleasant", "pleasant", "pleasant"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("asks Open-Meteo for the city's coordinates and caches the answer for 30 minutes", async () => {
    fetchMock.mockImplementation(() => reply({ temperature_2m: 24, precipitation: 1.2, weather_code: 63 }));
    expect(await currentWeather("Mumbai", 0)).toBe("rain");
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/api\.open-meteo\.com\/v1\/forecast\?latitude=19\.076&longitude=72\.8777&current=temperature_2m,precipitation,weather_code/);
    expect(await currentWeather("Mumbai", 29 * 60_000)).toBe("rain");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await currentWeather("Mumbai", 31 * 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await currentWeather("Pune", 0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("returns undefined on a network error, a timeout, a bad status or a malformed body", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    expect(await currentWeather("Delhi", 0)).toBeUndefined();
    fetchMock.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    expect(await currentWeather("Delhi", 3 * 60_000)).toBeUndefined();
    fetchMock.mockImplementationOnce(() => reply(sunny, false));
    expect(await currentWeather("Delhi", 6 * 60_000)).toBeUndefined();
    fetchMock.mockImplementationOnce(() => reply({ temperature_2m: "warm" }));
    expect(await currentWeather("Delhi", 9 * 60_000)).toBeUndefined();
  });

  it("passes a 1.5 s abort signal and retries a failure after two minutes, not before", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline")).mockImplementation(() => reply(sunny));
    expect(await currentWeather("Chennai", 0)).toBeUndefined();
    expect(fetchMock.mock.calls[0]![1]).toEqual({ signal: expect.any(AbortSignal) });
    expect(await currentWeather("Chennai", 60_000)).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await currentWeather("Chennai", 121_000)).toBe("pleasant");
  });
});
