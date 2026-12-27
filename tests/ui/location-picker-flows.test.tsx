// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render as mountTree, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));

import { api } from "@/components/api";
import { LocationPicker, type LocationValue } from "@/components/location-picker";
import { copy } from "@/components/location-view";
import { COORDS_HELP, pickLabel, reachLine, searchFoundLine, type Reach } from "@/components/location-state";
import { CITIES, GEOLOCATION_TIMEOUT_MS, GEOLOCATION_WATCHDOG_MARGIN_MS, RESOLVE_DEBOUNCE_MS, SEARCH_QUERY_MIN } from "@/core/constants";

import { apiError, deferred, fakeApi, type Handler } from "./support/fake-api";

const [HOME, OTHER] = CITIES;
const spot = { lat: 12.5, lng: 77.25 };
const served: Reach = { serviceable: true, city: HOME, restaurants_in_reach: 4, nearest_restaurant: { name: "Dosa Camp", distance_km: 1.2 }, fastest_eta_min: 21 };
const outside: Reach = { serviceable: false, nearest_city: OTHER, distance_km: 40, delivery_radius_km: 15 };
const hit = (label: string) => ({ label, lat: spot.lat, lng: spot.lng });

const changes: Array<Partial<LocationValue>> = [];
const blocked = vi.fn();
const geo = { getCurrentPosition: vi.fn() };
const realGeolocation = Object.getOwnPropertyDescriptor(navigator, "geolocation");
let user: ReturnType<typeof userEvent.setup>;

function serve(routes: Record<string, Handler>) {
  vi.mocked(api).mockImplementation(fakeApi(routes) as never);
}
const resolveCalls = () => vi.mocked(api).mock.calls.filter(([p]) => p === "/api/location/resolve");

function mount(initial: Partial<LocationValue> = {}, idleLine?: string) {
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
  return mountTree(<Host />);
}
const text = () => document.body.textContent ?? "";
const flush = () => act(async () => undefined);
const settleTimers = (ms = RESOLVE_DEBOUNCE_MS) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const starting = (words: string) => new RegExp(`^${words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const buttons = (name: string | RegExp) => screen.queryAllByRole("button", { name });
const options = () => {
  const list = screen.queryByRole("listbox");
  return list ? within(list).queryAllByRole("option") : [];
};
const search = () => screen.getByLabelText(copy.searchLabel) as HTMLInputElement;
const coords = () => screen.getByLabelText(copy.coordsLabel) as HTMLInputElement;
const cityBox = () => screen.getByLabelText(starting(copy.city)) as HTMLSelectElement;
const alerts = () => screen.queryAllByRole("alert").map((a) => a.textContent ?? "").filter(Boolean);
const focused = (el: Element) => document.activeElement === el;
/** Replaces the box's text in one change, like a paste over a selection. */
async function type(el: HTMLInputElement, value: string) {
  if (!value) return user.clear(el);
  await user.tripleClick(el);
  await user.paste(value);
}
const pressOn = (el: Element, key: string) => fireEvent.keyDown(el, { key });
const ownPick = { source: "pasted", ...spot } as const;

beforeEach(() => {
  vi.mocked(api).mockReset();
  changes.length = 0;
  blocked.mockClear();
  geo.getCurrentPosition.mockReset();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  // Testing Library drains its queue with a timer; it advances a faked one only when it finds a `jest` global.
  vi.stubGlobal("jest", { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
  user = userEvent.setup({ delay: null });
  Object.defineProperty(navigator, "geolocation", { value: geo, configurable: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (realGeolocation) Object.defineProperty(navigator, "geolocation", realGeolocation);
  else Reflect.deleteProperty(navigator, "geolocation");
});

describe("location picker: checking delivery", () => {
  it("measures nothing from the city centre and shows the saved line when it has one", () => {
    serve({});
    const saved = "Saved reach line";
    mount({}, saved);
    expect(text()).toContain(saved);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });

  it("without a saved line, says the city centre is a sample address", () => {
    serve({});
    mount();
    expect(text()).toContain(copy.centreStatus(HOME));
  });

  it("drops the saved line once the city changes", async () => {
    serve({});
    mount({}, "Saved reach line");
    await user.selectOptions(cityBox(), OTHER);
    expect(text()).not.toContain("Saved reach line");
    expect(changes).toEqual([{ city: OTHER, pick: undefined }]);
  });

  it("checks a chosen place right away, then says what delivers there", async () => {
    const answer = deferred<Reach>();
    serve({ "POST /api/location/resolve": () => answer.promise });
    mount({ pick: ownPick });
    expect(text()).toContain(copy.checking);
    await settleTimers(0);
    expect(resolveCalls()[0]![1]).toMatchObject({ method: "POST", body: spot });
    answer.resolve(served);
    await flush();
    expect(text()).toContain(reachLine(served));
    expect(changes).toEqual([]);
  });

  it("moves the form to the city the place belongs to", async () => {
    serve({ "POST /api/location/resolve": () => ({ ...served, city: OTHER }) });
    mount({ pick: ownPick });
    await settleTimers(0);
    expect(changes).toEqual([{ city: OTHER }]);
    expect(text()).toContain(reachLine({ ...served, city: OTHER }));
  });

  it("says so when the check fails, and the label of the chosen place stays", async () => {
    serve({
      "POST /api/location/resolve": () => {
        throw new Error("offline");
      },
    });
    mount({ pick: ownPick });
    await settleTimers(0);
    expect(text()).toContain(copy.checkFailed);
    expect(text()).toContain(copy.chosen(pickLabel(ownPick, HOME)));
  });

  it("a new choice cancels the check in flight and its failure is not shown", async () => {
    serve({
      "POST /api/location/resolve": (call) =>
        call.signal!.aborted ? served : new Promise((_, reject) => call.signal!.addEventListener("abort", () => reject(new Error("aborted")))),
    });
    mount({ pick: ownPick });
    await settleTimers(0);
    await type(search(), "x".repeat(SEARCH_QUERY_MIN));
    serve({
      "POST /api/location/search": () => ({ results: [{ label: "Elsewhere", lat: spot.lat + 1, lng: spot.lng }], attribution: "attr", provider_ok: true }),
      "POST /api/location/resolve": () => served,
    });
    await user.click(button(copy.searchButton));
    await flush();
    await user.click(options()[0]!);
    await settleTimers();
    expect(text()).not.toContain(copy.checkFailed);
    expect(text()).toContain(reachLine(served));
  });

  it("waits out the debounce for the second place but not the first", async () => {
    serve({ "POST /api/location/resolve": () => served });
    mount({ pick: ownPick });
    await settleTimers(0);
    expect(resolveCalls()).toHaveLength(1);
    await type(coords(), `${spot.lat + 1}, ${spot.lng}`);
    await user.click(button(copy.coordsButton));
    await settleTimers(RESOLVE_DEBOUNCE_MS - 1);
    expect(resolveCalls()).toHaveLength(1);
    await settleTimers(1);
    expect(resolveCalls()).toHaveLength(2);
  });
});

describe("location picker: outside the delivery area", () => {
  async function outOfArea() {
    serve({ "POST /api/location/resolve": () => outside });
    mount({ pick: ownPick });
    await settleTimers(0);
  }

  it("holds Save, shows why and puts focus on the way out", async () => {
    await outOfArea();
    expect(blocked).toHaveBeenLastCalledWith(true);
    expect(alerts()).toContain(reachLine(outside));
    expect(focused(button(copy.sampleButton(OTHER)))).toBe(true);
  });

  it("the sample address button switches to that city's centre and releases Save", async () => {
    await outOfArea();
    await user.click(button(copy.sampleButton(OTHER)));
    expect(changes).toEqual([{ city: OTHER, pick: { source: "centre" } }]);
    expect(blocked).toHaveBeenLastCalledWith(false);
    expect(buttons(copy.sampleButton(OTHER))).toHaveLength(0);
  });

  it("a new attempt drops the refused place first", async () => {
    await outOfArea();
    geo.getCurrentPosition.mockImplementation(() => undefined);
    await user.click(button(copy.gps));
    expect(changes[0]).toEqual({ pick: undefined });
  });

  it("searching again, or pasting coordinates, drops it too", async () => {
    await outOfArea();
    serve({ "POST /api/location/search": () => ({ results: [], attribution: "", provider_ok: true }), "POST /api/location/resolve": () => outside });
    await type(search(), "x".repeat(SEARCH_QUERY_MIN));
    await user.click(button(copy.searchButton));
    await flush();
    expect(changes.filter((c) => "pick" in c)).toHaveLength(1);
    cleanup();
    await outOfArea();
    await type(coords(), `${spot.lat}, ${spot.lng}`);
    await user.click(button(copy.coordsButton));
    expect(changes.filter((c) => "pick" in c && c.pick === undefined)).toHaveLength(2);
  });
});

describe("location picker: own location", () => {
  it("picks the position the browser reports", async () => {
    geo.getCurrentPosition.mockImplementation((ok: (p: unknown) => void) => ok({ coords: { latitude: spot.lat, longitude: spot.lng } }));
    serve({ "POST /api/location/resolve": () => served });
    mount();
    await user.click(button(copy.gps));
    await flush();
    expect(changes).toEqual([{ pick: { source: "gps", ...spot } }]);
    expect(text()).toContain(copy.chosen(pickLabel({ source: "gps", ...spot }, HOME)));
  });

  it("shows the busy state while the browser decides", async () => {
    geo.getCurrentPosition.mockImplementation(() => undefined);
    mount();
    await user.click(button(copy.gps));
    const asking = button(copy.gpsAsking) as HTMLButtonElement;
    expect(asking.disabled).toBe(true);
    expect(asking.getAttribute("aria-busy")).toBe("true");
  });

  it.each([
    [1, "denied"],
    [2, "unavailable"],
    [3, "timeout"],
  ] as const)("a browser refusal with code %i shows the %s message and sends focus to the paste box", async (code, kind) => {
    geo.getCurrentPosition.mockImplementation((_ok: unknown, bad: (e: { code: number }) => void) => bad({ code }));
    mount();
    await user.click(button(copy.gps));
    expect(alerts()).toEqual([copy.gpsProblem[kind]]);
    expect(focused(coords())).toBe(true);
    expect(changes).toEqual([]);
  });

  it("gives up when the browser never answers", async () => {
    geo.getCurrentPosition.mockImplementation(() => undefined);
    mount();
    await user.click(button(copy.gps));
    await settleTimers(GEOLOCATION_TIMEOUT_MS + GEOLOCATION_WATCHDOG_MARGIN_MS);
    expect(alerts()).toEqual([copy.gpsProblem.timeout]);
  });

  it("without browser support, says so and goes to the paste box", async () => {
    Object.defineProperty(navigator, "geolocation", { value: undefined, configurable: true });
    mount();
    await user.click(button(copy.gps));
    expect(alerts()).toEqual([copy.gpsProblem.unavailable]);
    expect(focused(coords())).toBe(true);
  });

  it("a late position does not overwrite a place chosen meanwhile", async () => {
    let answer!: (p: unknown) => void;
    geo.getCurrentPosition.mockImplementation((ok: (p: unknown) => void) => (answer = ok));
    mount();
    await user.click(button(copy.gps));
    await user.click(button(copy.centreButton(HOME)));
    await act(async () => answer({ coords: { latitude: spot.lat, longitude: spot.lng } }));
    expect(changes).toEqual([{ city: HOME, pick: { source: "centre" } }]);
    expect(buttons(copy.gpsAsking)).toHaveLength(0);
  });

  it("choosing a city while waiting ends the wait", async () => {
    geo.getCurrentPosition.mockImplementation(() => undefined);
    mount();
    await user.click(button(copy.gps));
    await user.selectOptions(cityBox(), OTHER);
    expect(buttons(copy.gpsAsking)).toHaveLength(0);
  });
});

describe("location picker: search", () => {
  const results = [hit("First place"), { label: "Second place", lat: spot.lat + 1, lng: spot.lng }];
  const found = { results, attribution: "Map credit", provider_ok: true };
  async function searched(response: Handler = () => found) {
    serve({ "POST /api/location/search": response, "POST /api/location/resolve": () => served });
    mount();
    await type(search(), "indira");
    await user.click(button(copy.searchButton));
    await screen.findByRole("button", { name: copy.searchButton }); // the button says "Searching…" until the reply is in
    await flush();
  }
  const selected = () => options().findIndex((o) => o.getAttribute("aria-selected") === "true");
  const searchCalls = () => vi.mocked(api).mock.calls.filter(([p]) => p === "/api/location/search");

  it("a short query is refused with what to type, and focus returns to the box", async () => {
    serve({});
    mount();
    await type(search(), "ab");
    await user.click(button(copy.searchButton));
    expect(alerts()).toEqual([copy.searchShort]);
    expect(focused(search())).toBe(true);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });

  it("sends the trimmed text and the city, then lists results with the first highlighted", async () => {
    serve({ "POST /api/location/search": () => found });
    mount();
    await type(search(), "  indira  ");
    await user.click(button(copy.searchButton));
    await flush();
    expect(vi.mocked(api).mock.calls[0]![1]).toMatchObject({ body: { q: "indira", city: HOME } });
    expect(options().map((o) => o.textContent)).toEqual(results.map((r) => r.label));
    expect(selected()).toBe(0);
    expect(text()).toContain(searchFoundLine(results.length));
    expect(text()).toContain(found.attribution);
  });

  it("arrow keys move the highlight, and the keys it uses do not reach the page", async () => {
    await searched();
    expect(pressOn(search(), "ArrowDown")).toBe(false);
    expect(selected()).toBe(1);
    expect(pressOn(search(), "x")).toBe(true);
  });

  it("Escape closes the list", async () => {
    await searched();
    pressOn(search(), "Escape");
    expect(options()).toHaveLength(0);
  });

  it("Enter on the highlighted result picks it", async () => {
    await searched();
    pressOn(search(), "ArrowDown");
    pressOn(search(), "Enter");
    await flush();
    expect(changes).toEqual([{ pick: { source: "search", ...results[1]! } }]);
    expect(options()).toHaveLength(0);
  });

  it("Enter with nothing highlighted searches", async () => {
    await searched(() => ({ results: [], attribution: "", provider_ok: true }));
    pressOn(search(), "Enter");
    await flush();
    expect(searchCalls()).toHaveLength(2);
  });

  it("clicking a result picks it and shows its name", async () => {
    await searched();
    await user.click(options()[1]!);
    expect(changes).toEqual([{ pick: { source: "search", ...results[1]! } }]);
    expect(text()).toContain(results[1]!.label);
  });

  it("no match, and a provider that is down, each say so", async () => {
    await searched(() => ({ results: [], attribution: "", provider_ok: true }));
    expect(alerts()).toEqual([copy.searchNone]);
    expect(selected()).toBe(-1);
    cleanup();
    await searched(() => ({ results: [], attribution: "", provider_ok: false }));
    expect(alerts()).toEqual([copy.searchDown]);
  });

  it("a rate-limit answer shows the server's words; other failures show the general one", async () => {
    await searched(() => {
      throw apiError(429, "RATE_LIMITED", "Slow down a little");
    });
    expect(alerts()).toEqual(["Slow down a little"]);
    cleanup();
    await searched(() => {
      throw apiError(500, "INTERNAL", "server detail");
    });
    expect(alerts()).toEqual([copy.searchFailed]);
    cleanup();
    await searched(() => {
      throw new Error("offline");
    });
    expect(alerts()).toEqual([copy.searchFailed]);
  });

  it("the button says it is searching while waiting", async () => {
    const wait = deferred<typeof found>();
    serve({ "POST /api/location/search": () => wait.promise });
    mount();
    await type(search(), "indira");
    await user.click(button(copy.searchButton));
    await flush();
    expect((button(copy.searching) as HTMLButtonElement).disabled).toBe(true);
    wait.resolve(found);
    await flush();
  });

  it("typing again discards a reply still on its way, whether it succeeds or fails", async () => {
    const late = deferred<typeof found>();
    serve({ "POST /api/location/search": () => late.promise });
    mount();
    await type(search(), "indira");
    await user.click(button(copy.searchButton));
    await type(search(), "indiranagar");
    late.resolve(found);
    await flush();
    expect(options()).toHaveLength(0);

    const failing = deferred<typeof found>();
    serve({ "POST /api/location/search": () => failing.promise });
    await user.click(button(copy.searchButton));
    await type(search(), "indiranagar2");
    failing.reject(new Error("late"));
    await flush();
    expect(alerts()).toEqual([]);
  });
});

describe("location picker: pasted coordinates", () => {
  it("applies good coordinates as the chosen place, by button or Enter", async () => {
    serve({ "POST /api/location/resolve": () => served });
    mount();
    await type(coords(), `${spot.lat}, ${spot.lng}`);
    await user.click(button(copy.coordsButton));
    expect(changes[0]).toEqual({ pick: { source: "pasted", ...spot } });
    expect(pressOn(coords(), "Enter")).toBe(false);
    expect(changes).toHaveLength(2);
    expect(pressOn(coords(), "a")).toBe(true);
    expect(changes).toHaveLength(2);
  });

  it("bad coordinates show help, mark the box invalid, focus it and keep the earlier choice", async () => {
    serve({ "POST /api/location/resolve": () => served });
    mount({ pick: ownPick });
    await settleTimers(0);
    await type(coords(), "not coordinates");
    await user.click(button(copy.coordsButton));
    const shown = alerts().join(" ");
    expect(shown).toContain(COORDS_HELP);
    expect(shown).toContain(pickLabel(ownPick, HOME));
    expect(coords().getAttribute("aria-invalid")).toBe("true");
    expect(focused(coords())).toBe(true);
    expect(changes).toEqual([]);
  });

  it("with no earlier choice the help does not mention one", async () => {
    serve({});
    mount();
    await type(coords(), "nope");
    await user.click(button(copy.coordsButton));
    expect(alerts()).toEqual([COORDS_HELP]);
  });

  it("the help updates as the text is fixed, and goes when it is good or empty", async () => {
    serve({});
    mount();
    await type(coords(), "nope");
    await user.click(button(copy.coordsButton));
    await type(coords(), "still nope");
    expect(alerts()).toEqual([COORDS_HELP]);
    await type(coords(), `${spot.lat}, ${spot.lng}`);
    expect(alerts()).toEqual([]);
    await type(coords(), "");
    expect(alerts()).toEqual([]);
  });

  it("typing before any attempt shows no error", async () => {
    serve({});
    mount();
    await type(coords(), "nope");
    expect(alerts()).toEqual([]);
  });
});

describe("location picker: address line and sample address", () => {
  it("reports the address as typed and shows how much of the limit is used", async () => {
    serve({});
    mount();
    const box = screen.getByLabelText(starting(copy.addressLabel)) as HTMLInputElement;
    await type(box, "Flat 4");
    expect(changes).toEqual([{ addressLine: "Flat 4" }]);
    expect(box.maxLength).toBeGreaterThan(0);
  });

  it("the sample address button picks the centre of the current city", async () => {
    serve({});
    mount();
    await user.click(button(copy.centreButton(HOME)));
    expect(changes).toEqual([{ city: HOME, pick: { source: "centre" } }]);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });
});
