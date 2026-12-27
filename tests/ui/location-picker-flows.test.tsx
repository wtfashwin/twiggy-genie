import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (orig) => (await import("./support/mini-dom")).withHooks(await orig<typeof import("react")>()));
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));

import { api } from "@/components/api";
import { LocationPicker, type LocationValue } from "@/components/location-picker";
import { copy } from "@/components/location-view";
import { COORDS_HELP, pickLabel, reachLine, searchFoundLine, type Reach } from "@/components/location-state";
import { CITIES, GEOLOCATION_TIMEOUT_MS, GEOLOCATION_WATCHDOG_MARGIN_MS, RESOLVE_DEBOUNCE_MS, SEARCH_QUERY_MIN } from "@/core/constants";

import { apiError, deferred, fakeApi, type Handler } from "./support/fake-api";
import { by, field, mount, typed, type App } from "./support/mini-dom";

const [HOME, OTHER] = CITIES;
const spot = { lat: 12.5, lng: 77.25 };
const served: Reach = { serviceable: true, city: HOME, restaurants_in_reach: 4, nearest_restaurant: { name: "Dosa Camp", distance_km: 1.2 }, fastest_eta_min: 21 };
const outside: Reach = { serviceable: false, nearest_city: OTHER, distance_km: 40, delivery_radius_km: 15 };
const hit = (label: string) => ({ label, lat: spot.lat, lng: spot.lng });

const changes: Array<Partial<LocationValue>> = [];
const blocked = vi.fn();
const geo = { getCurrentPosition: vi.fn() };

function serve(routes: Record<string, Handler>) {
  vi.mocked(api).mockImplementation(fakeApi(routes) as never);
}
const resolveCalls = () => vi.mocked(api).mock.calls.filter(([p]) => p === "/api/location/resolve");

function render(initial: Partial<LocationValue> = {}, idleLine?: string) {
  const Host = () => {
    const [value, setValue] = useState<LocationValue>({ city: HOME, pick: undefined, addressLine: "", ...initial });
    return (
      <LocationPicker
        value={value}
        idleLine={idleLine}
        onBlocked={blocked}
        onChange={(patch) => {
          changes.push(patch);
          setValue((v) => ({ ...v, ...patch }));
        }}
      />
    );
  };
  return mount(<Host />);
}
const settleTimers = async (app: App, ms = RESOLVE_DEBOUNCE_MS) => {
  await vi.advanceTimersByTimeAsync(ms);
  await app.settle();
};
const button = (app: App, name: string | RegExp) => app.get(by.role("button", name));
const search = (app: App) => field(app, copy.searchLabel);
const coords = (app: App) => field(app, copy.coordsLabel);
const alerts = (app: App) => app.all(by.role("alert")).map((a) => app.text(a)).filter(Boolean);
const type = (app: App, node: ReturnType<typeof search>, text: string) => app.fire(node, "onChange", typed(text));
const ownPick = { source: "pasted", ...spot } as const;
const starting = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);

beforeEach(() => {
  vi.mocked(api).mockReset();
  changes.length = 0;
  blocked.mockClear();
  geo.getCurrentPosition.mockReset();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("navigator", { geolocation: geo });
});
afterEach(() => vi.useRealTimers());

describe("location picker: checking delivery", () => {
  it("measures nothing from the city centre and shows the saved line when it has one", () => {
    serve({});
    const saved = "Saved reach line";
    const app = render({}, saved);
    expect(app.text()).toContain(saved);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });

  it("without a saved line, says the city centre is a sample address", () => {
    serve({});
    expect(render().text()).toContain(copy.centreStatus(HOME));
  });

  it("drops the saved line once the city changes", async () => {
    serve({});
    const app = render({}, "Saved reach line");
    await app.fire(field(app, starting(copy.city)), "onChange", typed(OTHER));
    expect(app.text()).not.toContain("Saved reach line");
    expect(changes).toEqual([{ city: OTHER, pick: undefined }]);
  });

  it("checks a chosen place right away, then says what delivers there", async () => {
    const answer = deferred<Reach>();
    serve({ "POST /api/location/resolve": () => answer.promise });
    const app = render({ pick: ownPick });
    expect(app.text()).toContain(copy.checking);
    await settleTimers(app, 0);
    expect(resolveCalls()[0]![1]).toMatchObject({ method: "POST", body: spot });
    answer.resolve(served);
    await app.settle();
    expect(app.text()).toContain(reachLine(served));
    expect(changes).toEqual([]);
  });

  it("moves the form to the city the place belongs to", async () => {
    serve({ "POST /api/location/resolve": () => ({ ...served, city: OTHER }) });
    const app = render({ pick: ownPick });
    await settleTimers(app, 0);
    expect(changes).toEqual([{ city: OTHER }]);
    expect(app.text()).toContain(reachLine({ ...served, city: OTHER }));
  });

  it("says so when the check fails, and the label of the chosen place stays", async () => {
    serve({
      "POST /api/location/resolve": () => {
        throw new Error("offline");
      },
    });
    const app = render({ pick: ownPick });
    await settleTimers(app, 0);
    expect(app.text()).toContain(copy.checkFailed);
    expect(app.text()).toContain(copy.chosen(pickLabel(ownPick, HOME)));
  });

  it("a new choice cancels the check in flight and its failure is not shown", async () => {
    serve({
      "POST /api/location/resolve": (call) =>
        call.signal!.aborted ? served : new Promise((_, reject) => call.signal!.addEventListener("abort", () => reject(new Error("aborted")))),
    });
    const app = render({ pick: ownPick });
    await settleTimers(app, 0);
    await type(app, search(app), "x".repeat(SEARCH_QUERY_MIN));
    serve({
      "POST /api/location/search": () => ({ results: [{ label: "Elsewhere", lat: spot.lat + 1, lng: spot.lng }], attribution: "attr", provider_ok: true }),
      "POST /api/location/resolve": () => served,
    });
    await app.fire(button(app, copy.searchButton), "onClick");
    await app.fire(app.get(by.role("option")), "onClick");
    await settleTimers(app);
    expect(app.text()).not.toContain(copy.checkFailed);
    expect(app.text()).toContain(reachLine(served));
  });

  it("waits out the debounce for the second place but not the first", async () => {
    serve({ "POST /api/location/resolve": () => served });
    const app = render({ pick: ownPick });
    await settleTimers(app, 0);
    expect(resolveCalls()).toHaveLength(1);
    await app.fire(coords(app), "onChange", typed(`${spot.lat + 1}, ${spot.lng}`));
    await app.fire(button(app, copy.coordsButton), "onClick");
    await settleTimers(app, RESOLVE_DEBOUNCE_MS - 1);
    expect(resolveCalls()).toHaveLength(1);
    await settleTimers(app, 1);
    expect(resolveCalls()).toHaveLength(2);
  });
});

describe("location picker: outside the delivery area", () => {
  async function outOfArea() {
    serve({ "POST /api/location/resolve": () => outside });
    const app = render({ pick: ownPick });
    await settleTimers(app, 0);
    return app;
  }

  it("holds Save, shows why and puts focus on the way out", async () => {
    const app = await outOfArea();
    expect(blocked).toHaveBeenLastCalledWith(true);
    expect(alerts(app)).toContain(reachLine(outside));
    expect(app.isFocused(button(app, copy.sampleButton(OTHER)))).toBe(true);
  });

  it("the sample address button switches to that city's centre and releases Save", async () => {
    const app = await outOfArea();
    await app.fire(button(app, copy.sampleButton(OTHER)), "onClick");
    expect(changes).toEqual([{ city: OTHER, pick: { source: "centre" } }]);
    expect(blocked).toHaveBeenLastCalledWith(false);
    expect(app.all(by.role("button", copy.sampleButton(OTHER)))).toHaveLength(0);
  });

  it("a new attempt drops the refused place first", async () => {
    const app = await outOfArea();
    geo.getCurrentPosition.mockImplementation(() => undefined);
    await app.fire(button(app, copy.gps), "onClick");
    expect(changes[0]).toEqual({ pick: undefined });
  });

  it("searching again, or pasting coordinates, drops it too", async () => {
    const app = await outOfArea();
    serve({ "POST /api/location/search": () => ({ results: [], attribution: "", provider_ok: true }), "POST /api/location/resolve": () => outside });
    await type(app, search(app), "x".repeat(SEARCH_QUERY_MIN));
    await app.fire(button(app, copy.searchButton), "onClick");
    expect(changes.filter((c) => "pick" in c)).toHaveLength(1);
    const again = await outOfArea();
    await type(again, coords(again), `${spot.lat}, ${spot.lng}`);
    await again.fire(button(again, copy.coordsButton), "onClick");
    expect(changes.filter((c) => "pick" in c && c.pick === undefined)).toHaveLength(2);
  });
});

describe("location picker: own location", () => {
  it("picks the position the browser reports", async () => {
    geo.getCurrentPosition.mockImplementation((ok: (p: unknown) => void) => ok({ coords: { latitude: spot.lat, longitude: spot.lng } }));
    serve({ "POST /api/location/resolve": () => served });
    const app = render();
    await app.fire(button(app, copy.gps), "onClick");
    expect(changes).toEqual([{ pick: { source: "gps", ...spot } }]);
    expect(app.text()).toContain(copy.chosen(pickLabel({ source: "gps", ...spot }, HOME)));
  });

  it("shows the busy state while the browser decides", async () => {
    geo.getCurrentPosition.mockImplementation(() => undefined);
    const app = render();
    await app.fire(button(app, copy.gps), "onClick");
    const asking = app.get(by.role("button", copy.gpsAsking));
    expect(asking.props.disabled).toBe(true);
    expect(asking.props["aria-busy"]).toBe(true);
  });

  it.each([
    [1, "denied"],
    [2, "unavailable"],
    [3, "timeout"],
  ] as const)("a browser refusal with code %i shows the %s message and sends focus to the paste box", async (code, kind) => {
    geo.getCurrentPosition.mockImplementation((_ok: unknown, bad: (e: { code: number }) => void) => bad({ code }));
    const app = render();
    await app.fire(button(app, copy.gps), "onClick");
    expect(alerts(app)).toEqual([copy.gpsProblem[kind]]);
    expect(app.isFocused(coords(app))).toBe(true);
    expect(changes).toEqual([]);
  });

  it("gives up when the browser never answers", async () => {
    geo.getCurrentPosition.mockImplementation(() => undefined);
    const app = render();
    await app.fire(button(app, copy.gps), "onClick");
    await settleTimers(app, GEOLOCATION_TIMEOUT_MS + GEOLOCATION_WATCHDOG_MARGIN_MS);
    expect(alerts(app)).toEqual([copy.gpsProblem.timeout]);
  });

  it("without browser support, says so and goes to the paste box", async () => {
    vi.stubGlobal("navigator", {});
    const app = render();
    await app.fire(button(app, copy.gps), "onClick");
    expect(alerts(app)).toEqual([copy.gpsProblem.unavailable]);
    expect(app.isFocused(coords(app))).toBe(true);
  });

  it("a late position does not overwrite a place chosen meanwhile", async () => {
    let answer!: (p: unknown) => void;
    geo.getCurrentPosition.mockImplementation((ok: (p: unknown) => void) => (answer = ok));
    const app = render();
    await app.fire(button(app, copy.gps), "onClick");
    await app.fire(button(app, copy.centreButton(HOME)), "onClick");
    answer({ coords: { latitude: spot.lat, longitude: spot.lng } });
    await app.settle();
    expect(changes).toEqual([{ city: HOME, pick: { source: "centre" } }]);
    expect(app.all(by.role("button", copy.gpsAsking))).toHaveLength(0);
  });

  it("choosing a city while waiting ends the wait", async () => {
    geo.getCurrentPosition.mockImplementation(() => undefined);
    const app = render();
    await app.fire(button(app, copy.gps), "onClick");
    await app.fire(field(app, starting(copy.city)), "onChange", typed(OTHER));
    expect(app.all(by.role("button", copy.gpsAsking))).toHaveLength(0);
  });
});

describe("location picker: search", () => {
  const results = [hit("First place"), { label: "Second place", lat: spot.lat + 1, lng: spot.lng }];
  const found = { results, attribution: "Map credit", provider_ok: true };
  async function searched(response: Handler = () => found) {
    serve({ "POST /api/location/search": response, "POST /api/location/resolve": () => served });
    const app = render();
    await type(app, search(app), "indira");
    await app.fire(button(app, copy.searchButton), "onClick");
    return app;
  }
  const selected = (app: App) => app.all(by.role("option")).findIndex((o) => o.props["aria-selected"] === true);

  it("a short query is refused with what to type, and focus returns to the box", async () => {
    serve({});
    const app = render();
    await type(app, search(app), "ab");
    await app.fire(button(app, copy.searchButton), "onClick");
    expect(alerts(app)).toEqual([copy.searchShort]);
    expect(app.isFocused(search(app))).toBe(true);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });

  it("sends the trimmed text and the city, then lists results with the first highlighted", async () => {
    serve({ "POST /api/location/search": () => found });
    const app = render();
    await type(app, search(app), "  indira  ");
    await app.fire(button(app, copy.searchButton), "onClick");
    expect(vi.mocked(api).mock.calls[0]![1]).toMatchObject({ body: { q: "indira", city: HOME } });
    expect(app.all(by.role("option")).map((o) => app.text(o))).toEqual(results.map((r) => r.label));
    expect(selected(app)).toBe(0);
    expect(app.text()).toContain(searchFoundLine(results.length));
    expect(app.text()).toContain(found.attribution);
  });

  it("arrow keys move the highlight, and the keys it uses do not reach the page", async () => {
    const app = await searched();
    const stop = vi.fn();
    await app.fire(search(app), "onKeyDown", { key: "ArrowDown", preventDefault: stop });
    expect(selected(app)).toBe(1);
    expect(stop).toHaveBeenCalledTimes(1);
    await app.fire(search(app), "onKeyDown", { key: "x", preventDefault: stop });
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("Escape closes the list", async () => {
    const app = await searched();
    await app.fire(search(app), "onKeyDown", { key: "Escape", preventDefault: () => undefined });
    expect(app.all(by.role("option"))).toHaveLength(0);
  });

  it("Enter on the highlighted result picks it", async () => {
    const app = await searched();
    await app.fire(search(app), "onKeyDown", { key: "ArrowDown", preventDefault: () => undefined });
    await app.fire(search(app), "onKeyDown", { key: "Enter", preventDefault: () => undefined });
    expect(changes).toEqual([{ pick: { source: "search", ...results[1]! } }]);
    expect(app.all(by.role("option"))).toHaveLength(0);
  });

  it("Enter with nothing highlighted searches", async () => {
    const app = await searched(() => ({ results: [], attribution: "", provider_ok: true }));
    await app.fire(search(app), "onKeyDown", { key: "Enter", preventDefault: () => undefined });
    expect(vi.mocked(api).mock.calls.filter(([p]) => p === "/api/location/search")).toHaveLength(2);
  });

  it("clicking a result picks it and shows its name", async () => {
    const app = await searched();
    await app.fire(app.all(by.role("option"))[1]!, "onClick");
    expect(changes).toEqual([{ pick: { source: "search", ...results[1]! } }]);
    expect(app.text()).toContain(results[1]!.label);
  });

  it("no match, and a provider that is down, each say so", async () => {
    const none = await searched(() => ({ results: [], attribution: "", provider_ok: true }));
    expect(alerts(none)).toEqual([copy.searchNone]);
    expect(selected(none)).toBe(-1);
    const down = await searched(() => ({ results: [], attribution: "", provider_ok: false }));
    expect(alerts(down)).toEqual([copy.searchDown]);
  });

  it("a rate-limit answer shows the server's words; other failures show the general one", async () => {
    const limited = await searched(() => {
      throw apiError(429, "RATE_LIMITED", "Slow down a little");
    });
    expect(alerts(limited)).toEqual(["Slow down a little"]);
    const failed = await searched(() => {
      throw apiError(500, "INTERNAL", "server detail");
    });
    expect(alerts(failed)).toEqual([copy.searchFailed]);
    const offline = await searched(() => {
      throw new Error("offline");
    });
    expect(alerts(offline)).toEqual([copy.searchFailed]);
  });

  it("the button says it is searching while waiting", async () => {
    const wait = deferred<typeof found>();
    serve({ "POST /api/location/search": () => wait.promise });
    const app = render();
    await type(app, search(app), "indira");
    const pending = app.fire(button(app, copy.searchButton), "onClick");
    await app.settle();
    expect(app.get(by.role("button", copy.searching)).props.disabled).toBe(true);
    wait.resolve(found);
    await pending;
  });

  it("typing again discards a reply still on its way, whether it succeeds or fails", async () => {
    const late = deferred<typeof found>();
    serve({ "POST /api/location/search": () => late.promise });
    const app = render();
    await type(app, search(app), "indira");
    const first = app.fire(button(app, copy.searchButton), "onClick");
    await type(app, search(app), "indiranagar");
    late.resolve(found);
    await first;
    expect(app.all(by.role("option"))).toHaveLength(0);

    const failing = deferred<typeof found>();
    serve({ "POST /api/location/search": () => failing.promise });
    const second = app.fire(button(app, copy.searchButton), "onClick");
    await type(app, search(app), "indiranagar2");
    failing.reject(new Error("late"));
    await second;
    expect(alerts(app)).toEqual([]);
  });
});

describe("location picker: pasted coordinates", () => {
  it("applies good coordinates as the chosen place, by button or Enter", async () => {
    serve({ "POST /api/location/resolve": () => served });
    const app = render();
    await type(app, coords(app), `${spot.lat}, ${spot.lng}`);
    await app.fire(button(app, copy.coordsButton), "onClick");
    expect(changes[0]).toEqual({ pick: { source: "pasted", ...spot } });
    const stop = vi.fn();
    await app.fire(coords(app), "onKeyDown", { key: "Enter", preventDefault: stop });
    expect(stop).toHaveBeenCalled();
    expect(changes).toHaveLength(2);
    await app.fire(coords(app), "onKeyDown", { key: "a", preventDefault: stop });
    expect(changes).toHaveLength(2);
  });

  it("bad coordinates show help, mark the box invalid, focus it and keep the earlier choice", async () => {
    serve({ "POST /api/location/resolve": () => served });
    const app = render({ pick: ownPick });
    await settleTimers(app, 0);
    await type(app, coords(app), "not coordinates");
    await app.fire(button(app, copy.coordsButton), "onClick");
    const text = alerts(app).join(" ");
    expect(text).toContain(COORDS_HELP);
    expect(text).toContain("Pinned location");
    expect(coords(app).props["aria-invalid"]).toBe(true);
    expect(app.isFocused(coords(app))).toBe(true);
    expect(changes).toEqual([]);
  });

  it("with no earlier choice the help does not mention one", async () => {
    serve({});
    const app = render();
    await type(app, coords(app), "nope");
    await app.fire(button(app, copy.coordsButton), "onClick");
    expect(alerts(app)).toEqual([COORDS_HELP]);
  });

  it("the help updates as the text is fixed, and goes when it is good or empty", async () => {
    serve({});
    const app = render();
    await type(app, coords(app), "nope");
    await app.fire(button(app, copy.coordsButton), "onClick");
    await type(app, coords(app), "still nope");
    expect(alerts(app)).toEqual([COORDS_HELP]);
    await type(app, coords(app), `${spot.lat}, ${spot.lng}`);
    expect(alerts(app)).toEqual([]);
    await type(app, coords(app), "");
    expect(alerts(app)).toEqual([]);
  });

  it("typing before any attempt shows no error", async () => {
    serve({});
    const app = render();
    await type(app, coords(app), "nope");
    expect(alerts(app)).toEqual([]);
  });
});

describe("location picker: address line and sample address", () => {
  it("reports the address as typed and shows how much of the limit is used", async () => {
    serve({});
    const app = render();
    const box = field(app, starting(copy.addressLabel));
    await app.fire(box, "onChange", typed("Flat 4"));
    expect(changes).toEqual([{ addressLine: "Flat 4" }]);
    expect(box.props.maxLength).toBeGreaterThan(0);
  });

  it("the sample address button picks the centre of the current city", async () => {
    serve({});
    const app = render();
    await app.fire(button(app, copy.centreButton(HOME)), "onClick");
    expect(changes).toEqual([{ city: HOME, pick: { source: "centre" } }]);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });
});
