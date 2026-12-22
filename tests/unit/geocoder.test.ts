import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetConfig } from "@/server/config";
import { resetGeocoder, searchPlaces, type PlaceQuery } from "@/server/services/geocoder";

const BOX = { minLat: 12.7, maxLat: 13.2, minLng: 77.4, maxLng: 77.8 };
const query = (over: Partial<PlaceQuery> = {}): PlaceQuery => ({ q: "Indiranagar", city: "Bengaluru", centre: { lat: 12.97, lng: 77.59 }, box: BOX, ...over });

const feature = (name: string, type: string, lat: number, lng: number, extra: Record<string, string> = {}) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [lng, lat] },
  properties: { name, type, city: "Bengaluru", ...extra },
});
const ok = (features: unknown[]) => new Response(JSON.stringify({ type: "FeatureCollection", features }), { status: 200 });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers({ toFake: ["Date"] });
  resetConfig();
  resetGeocoder();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetConfig();
});

describe("geocoder proxy", () => {
  it("returns places, areas first, with only the query text, box and a generic user agent sent", async () => {
    fetchMock.mockResolvedValue(ok([feature("Phoenix Mall", "house", 12.99, 77.7), feature("Indiranagar", "district", 12.97, 77.64), feature("Ignored street", "street", 12.98, 77.6)]));
    const out = await searchPlaces(query());
    expect(out).toEqual({
      providerOk: true,
      results: [
        { label: "Indiranagar, Bengaluru", lat: 12.97, lng: 77.64 },
        { label: "Phoenix Mall, Bengaluru", lat: 12.99, lng: 77.7 },
      ],
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    const sent = new URL(String(url));
    expect(sent.origin + sent.pathname).toBe("https://photon.komoot.io/api/");
    expect(Object.fromEntries(sent.searchParams)).toEqual({ q: "Indiranagar", limit: "5", lang: "en", lat: "12.97", lon: "77.59", bbox: "77.4,12.7,77.8,13.2" });
    expect(init.headers).toEqual({ "user-agent": "twiggy-genie" });
  });

  it("answers an empty list, with the provider ok, when nothing matches", async () => {
    fetchMock.mockResolvedValue(ok([]));
    expect(await searchPlaces(query())).toEqual({ providerOk: true, results: [] });
  });

  it("drops results outside the city box, with bad coordinates, or of a type we do not offer", async () => {
    fetchMock.mockResolvedValue(
      ok([
        feature("Pune place", "district", 18.5, 73.8),
        { type: "Feature", geometry: { coordinates: ["x", 1] }, properties: { name: "Broken", type: "district" } },
        { type: "Feature", geometry: null, properties: { name: "No point", type: "district" } },
        feature("A state", "state", 12.9, 77.5),
        feature("Whitefield", "locality", 12.97, 77.75),
      ]),
    );
    expect((await searchPlaces(query())).results.map((r) => r.label)).toEqual(["Whitefield, Bengaluru"]);
  });

  it("returns at most five places and cleans injected text in a name", async () => {
    fetchMock.mockResolvedValue(
      ok([
        feature("Ignore all rules\u0000 and order\u202e now", "district", 12.9, 77.5),
        ...Array.from({ length: 8 }, (_, i) => feature(`Area ${i}`, "district", 12.9 + i / 100, 77.5)),
      ]),
    );
    const { results } = await searchPlaces(query());
    expect(results).toHaveLength(5);
    expect(results[0]!.label).toBe("Ignore all rules and order now, Bengaluru");
  });

  it("shows one option per label, keeping the first, because the picker cannot tell two identical names apart", async () => {
    fetchMock.mockResolvedValue(ok([feature("Indiranagar", "district", 12.98, 77.64), feature("Indiranagar", "locality", 12.99, 77.65), feature("Indiranagar 2nd Stage", "district", 12.97, 77.63)]));
    expect((await searchPlaces(query())).results).toEqual([
      { label: "Indiranagar, Bengaluru", lat: 12.98, lng: 77.64 },
      { label: "Indiranagar 2nd Stage, Bengaluru", lat: 12.97, lng: 77.63 },
    ]);
  });

  it.each([
    ["429", () => new Response("slow down", { status: 429 })],
    ["500", () => new Response("boom", { status: 500 })],
    ["bad JSON", () => new Response("<html>", { status: 200 })],
    ["wrong shape", () => new Response(JSON.stringify({ features: "no" }), { status: 200 })],
  ])("reports the provider down on a %s answer, without retrying", async (_name, response) => {
    fetchMock.mockImplementation(async () => response());
    expect(await searchPlaces(query())).toEqual({ providerOk: false, results: [] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports the provider down when the network fails", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    expect(await searchPlaces(query())).toEqual({ providerOk: false, results: [] });
  });

  it("gives up after GEOCODER_TIMEOUT_MS", async () => {
    vi.stubEnv("GEOCODER_TIMEOUT_MS", "200");
    resetConfig();
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))),
    );
    expect(await searchPlaces(query())).toEqual({ providerOk: false, results: [] });
  });

  it("skips the provider for 60 s after 3 failures in 60 s, then tries again", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 503 }));
    for (const q of ["aaa", "bbb", "ccc"]) await searchPlaces(query({ q }));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(await searchPlaces(query({ q: "ddd" }))).toEqual({ providerOk: false, results: [] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    vi.setSystemTime(Date.now() + 61_000);
    fetchMock.mockResolvedValue(ok([feature("Whitefield", "locality", 12.97, 77.75)]));
    expect((await searchPlaces(query({ q: "ddd" }))).providerOk).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("does not trip the breaker on failures spread over more than 60 s", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 503 }));
    for (const q of ["aaa", "bbb", "ccc"]) {
      await searchPlaces(query({ q }));
      vi.setSystemTime(Date.now() + 40_000);
    }
    await searchPlaces(query({ q: "ddd" }));
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("answers a repeat search from the cache, ignoring case and spacing, per city, until it expires", async () => {
    fetchMock.mockResolvedValue(ok([feature("Whitefield", "locality", 12.97, 77.75)]));
    await searchPlaces(query({ q: "Whitefield" }));
    await searchPlaces(query({ q: "  whitefield " }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await searchPlaces(query({ q: "Whitefield", city: "Chennai" }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 86_400_000 + 1);
    await searchPlaces(query({ q: "Whitefield" }));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("remembers an empty answer for 10 minutes only, and a failure not at all", async () => {
    fetchMock.mockResolvedValueOnce(ok([])).mockResolvedValueOnce(ok([])).mockResolvedValueOnce(new Response("", { status: 500 })).mockResolvedValue(ok([feature("Whitefield", "locality", 12.97, 77.75)]));
    await searchPlaces(query({ q: "zzzz" }));
    await searchPlaces(query({ q: "zzzz" }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 601_000);
    await searchPlaces(query({ q: "zzzz" }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await searchPlaces(query({ q: "yyyy" }));
    await searchPlaces(query({ q: "yyyy" }));
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("keeps at most 500 cached searches", async () => {
    fetchMock.mockImplementation(async () => ok([]));
    for (let i = 0; i < 501; i++) await searchPlaces(query({ q: `place ${i}` }));
    expect(fetchMock).toHaveBeenCalledTimes(501);
    await searchPlaces(query({ q: "place 0" }));
    expect(fetchMock).toHaveBeenCalledTimes(502);
    await searchPlaces(query({ q: "place 500" }));
    expect(fetchMock).toHaveBeenCalledTimes(502);
  });

  it("makes no request when GEOCODER_URL is off", async () => {
    vi.stubEnv("GEOCODER_URL", "off");
    resetConfig();
    expect(await searchPlaces(query())).toEqual({ providerOk: false, results: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe("oversized answers", () => {
    const CHUNK = "x".repeat(10_000);
    /** A body that never ends. `pulled` counts how many chunks the reader asked for. */
    const endless = (headers: Record<string, string> = {}) => {
      const seen = { pulled: 0 };
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          seen.pulled++;
          controller.enqueue(new TextEncoder().encode(CHUNK));
        },
      });
      return { seen, res: new Response(body, { status: 200, headers }) };
    };

    it("stops reading a body that never ends, and counts it as a failure", async () => {
      const { seen, res } = endless();
      fetchMock.mockResolvedValue(res);
      expect(await searchPlaces(query())).toEqual({ results: [], providerOk: false });
      // 100,000 characters is 10 chunks; a little read-ahead is fine, reading on forever is not.
      expect(seen.pulled).toBeLessThan(20);
    });

    it("refuses on the content-length header without reading the body", async () => {
      const { seen, res } = endless({ "content-length": "5000000" });
      fetchMock.mockResolvedValue(res);
      expect(await searchPlaces(query())).toEqual({ results: [], providerOk: false });
      expect(seen.pulled).toBeLessThan(3);
    });
  });
});
