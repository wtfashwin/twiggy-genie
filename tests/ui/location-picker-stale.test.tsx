import { beforeEach, describe, expect, it, vi } from "vitest";

// No DOM here, so a tiny hook runner stands in for React: slots in call order, effects never run.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], at: 0 }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: <T,>(init: T | (() => T)) => {
    const k = hooks.at++;
    if (!(k in hooks.slots)) hooks.slots[k] = typeof init === "function" ? (init as () => T)() : init;
    return [hooks.slots[k] as T, (v: T | ((p: T) => T)) => void (hooks.slots[k] = typeof v === "function" ? (v as (p: T) => T)(hooks.slots[k] as T) : v)];
  },
  useRef: <T,>(init: T) => {
    const k = hooks.at++;
    if (!(k in hooks.slots)) hooks.slots[k] = { current: init };
    return hooks.slots[k];
  },
  useEffect: () => undefined,
}));
vi.mock("@/components/api", () => ({ api: vi.fn(), ApiError: class extends Error {} }));
vi.mock("@/core/constants", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/core/constants")>()), SEARCH_QUERY_MIN: 1 }));

import { api } from "@/components/api";
import { LocationPicker } from "@/components/location-picker";
import type { Pick } from "@/components/location-state";
import type { Handlers, ViewState } from "@/components/location-view";

const onChange = vi.fn();
function render(pick?: Pick): { on: Handlers; state: ViewState } {
  hooks.at = 0;
  const el = LocationPicker({ value: { city: "Bengaluru", pick, addressLine: "" }, onChange }) as unknown as { props: { on: Handlers; state: ViewState } };
  return el.props;
}
const flush = () => new Promise((r) => setTimeout(r, 0));
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
const hit = (label: string) => ({ results: [{ label, lat: 12.9, lng: 77.6 }], attribution: "", provider_ok: true });

beforeEach(() => {
  hooks.slots = [];
  onChange.mockClear();
  vi.mocked(api).mockReset();
});

describe("a late reply never beats a newer choice", () => {
  it("a GPS fix that arrives after a search result was picked is dropped", () => {
    let fix!: PositionCallback;
    vi.stubGlobal("navigator", { geolocation: { getCurrentPosition: (ok: PositionCallback) => (fix = ok) } });
    render().on.onGps();
    render().on.onResult({ label: "Indiranagar", lat: 12.97, lng: 77.64 });
    fix({ coords: { latitude: 1, longitude: 2 } } as GeolocationPosition);
    const picks = onChange.mock.calls.map(([patch]) => patch.pick).filter(Boolean);
    expect(picks).toEqual([{ source: "search", lat: 12.97, lng: 77.64, label: "Indiranagar" }]);
    expect(render().state.gps).toBe("idle");
  });

  it("an old search reply that arrives after a newer one is dropped", async () => {
    const first = deferred<ReturnType<typeof hit>>();
    const second = deferred<ReturnType<typeof hit>>();
    vi.mocked(api).mockReturnValueOnce(first.promise as never).mockReturnValueOnce(second.promise as never);
    render().on.onQ("indira");
    void render().on.onSearch();
    void render().on.onSearch();
    second.resolve(hit("new"));
    await flush();
    first.resolve(hit("old"));
    await flush();
    expect(render().state.search.results.map((r) => r.label)).toEqual(["new"]);
  });
});

describe("the city-centre default", () => {
  it("asks the server nothing: its reach state stays idle", () => {
    expect(render().state.reach).toEqual({ kind: "idle" });
  });
});

describe("a failed paste of coordinates", () => {
  const earlier: Pick = { source: "search", lat: 12.97, lng: 77.64, label: "Indiranagar" };

  it("keeps the earlier pick and says so", () => {
    render(earlier);
    render(earlier).on.onCoords("hello");
    render(earlier).on.onCoordsApply();
    expect(onChange).not.toHaveBeenCalled();
    expect(render(earlier).state.coordsError).toBe("Type latitude and longitude, like 12.9716, 77.5946. Your earlier choice, Indiranagar, is kept.");
  });

  it("keeps saying so while the user edits, and says nothing about a kept choice when there was none", () => {
    render(earlier).on.onCoords("hello");
    render(earlier).on.onCoordsApply();
    render(earlier).on.onCoords("hello 2");
    expect(render(earlier).state.coordsError).toContain("is kept");
    hooks.slots = [];
    render().on.onCoords("hello");
    render().on.onCoordsApply();
    expect(render().state.coordsError).toBe("Type latitude and longitude, like 12.9716, 77.5946.");
  });
});

describe("a new location attempt after an out-of-area pick", () => {
  const out: Pick = { source: "pasted", lat: 28.98, lng: 77.71 };
  // Effects never run here, so seed the answer the resolve call would have stored: useState slot 1 is `settled`.
  const seedOutOfArea = () => {
    hooks.slots = [];
    hooks.slots[1] = { key: `${out.lat},${out.lng}`, state: { kind: "ok", reach: { serviceable: false, nearest_city: "Delhi", distance_km: 30, delivery_radius_km: 10 } } };
  };
  beforeEach(seedOutOfArea);

  it("starts with the out-of-area alert on screen", () => {
    expect(render(out).state.reach).toMatchObject({ kind: "ok" });
  });

  it("a paste, even a failed one, drops the out-of-area pick so no old alert or 'kept' line stays", () => {
    render(out).on.onCoords("hello");
    render(out).on.onCoordsApply();
    expect(onChange).toHaveBeenCalledWith({ pick: undefined });
  });

  it("the failed paste's message does not claim the dropped pick is kept", () => {
    render(out).on.onCoords("hello");
    render(out).on.onCoordsApply();
    expect(render().state.coordsError).toBe("Type latitude and longitude, like 12.9716, 77.5946.");
  });

  it("a GPS try drops it", () => {
    vi.stubGlobal("navigator", { geolocation: { getCurrentPosition: () => undefined } });
    render(out).on.onGps();
    expect(onChange).toHaveBeenCalledWith({ pick: undefined });
  });

  it("a search drops it", async () => {
    vi.mocked(api).mockResolvedValue(hit("x"));
    render(out).on.onQ("indira");
    await render(out).on.onSearch();
    expect(onChange).toHaveBeenCalledWith({ pick: undefined });
  });

  it("a place in area is not dropped by a failed paste", () => {
    hooks.slots = [];
    const ok: Pick = { source: "search", lat: 12.97, lng: 77.64, label: "Indiranagar" };
    hooks.slots[1] = { key: "12.97,77.64", state: { kind: "ok", reach: { serviceable: true, city: "Bengaluru", restaurants_in_reach: 3 } } };
    render(ok).on.onCoords("hello");
    render(ok).on.onCoordsApply();
    expect(onChange).not.toHaveBeenCalled();
  });
});
