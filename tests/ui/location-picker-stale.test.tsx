// @vitest-environment happy-dom
import { act, cleanup, render as mountTree, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));

import { api } from "@/components/api";
import { LocationPicker, type LocationValue } from "@/components/location-picker";
import { copy } from "@/components/location-view";
import { coordsHelp, COORDS_HELP, pickLabel, reachLine, type Pick, type Reach } from "@/components/location-state";
import { CITIES, SEARCH_QUERY_MIN } from "@/core/constants";

import { deferred, fakeApi, type Handler } from "./support/fake-api";

const [HOME, OTHER] = CITIES;
const inArea: Reach = { serviceable: true, city: HOME, restaurants_in_reach: 3 };
const outOfArea: Reach = { serviceable: false, nearest_city: OTHER, distance_km: 30, delivery_radius_km: 10 };
const earlier: Pick = { source: "search", lat: 12.97, lng: 77.64, label: "Indiranagar" };
const refused: Pick = { source: "pasted", lat: 28.98, lng: 77.71 };
const query = "i".repeat(SEARCH_QUERY_MIN);
const answerWith = (label: string) => ({ results: [{ label, lat: 12.9, lng: 77.6 }], attribution: "", provider_ok: true });

const changes: Array<Partial<LocationValue>> = [];
const picks = () => changes.filter((c) => "pick" in c);
let user: ReturnType<typeof userEvent.setup>;

function serve(routes: Record<string, Handler>) {
  vi.mocked(api).mockImplementation(fakeApi(routes) as never);
}
function mount(pick?: Pick) {
  const Host = () => {
    const [value, setValue] = useState<LocationValue>({ city: HOME, pick, addressLine: "" });
    return (
      <LocationPicker
        value={value}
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
const settleFirstCheck = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const button = (name: string) => screen.getByRole("button", { name });
const search = () => screen.getByLabelText(copy.searchLabel) as HTMLInputElement;
const coords = () => screen.getByLabelText(copy.coordsLabel) as HTMLInputElement;
const alerts = () => screen.queryAllByRole("alert").map((a) => a.textContent ?? "");
const listed = () => screen.queryByRole("listbox")?.textContent ?? "";
async function pasteInto(box: HTMLInputElement, value: string) {
  await user.tripleClick(box);
  await user.paste(value);
}

beforeEach(() => {
  changes.length = 0;
  vi.mocked(api).mockReset();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  // Testing Library drains its queue with a timer; it advances a faked one only when it finds a `jest` global.
  vi.stubGlobal("jest", { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
  user = userEvent.setup({ delay: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a late reply never beats a newer choice", () => {
  it("a GPS fix that arrives after a search result was picked is dropped", async () => {
    let fix!: (p: unknown) => void;
    vi.stubGlobal("navigator", { ...navigator, geolocation: { getCurrentPosition: (ok: (p: unknown) => void) => (fix = ok) } });
    serve({ "POST /api/location/search": () => answerWith("Indiranagar"), "POST /api/location/resolve": () => inArea });
    mount();
    await user.click(button(copy.gps));
    await pasteInto(search(), query);
    await user.click(button(copy.searchButton));
    await flush();
    await user.click(await screen.findByRole("option", { name: "Indiranagar" }));
    await waitFor(() => expect(picks()).toHaveLength(1)); // the choice has landed before the late fix does
    await act(async () => fix({ coords: { latitude: 1, longitude: 2 } }));
    expect(picks().map((c) => c.pick)).toEqual([{ source: "search", lat: 12.9, lng: 77.6, label: "Indiranagar" }]);
    expect(screen.queryAllByRole("button", { name: copy.gpsAsking })).toHaveLength(0);
  });

  it("an old search reply that arrives after a newer one is dropped", async () => {
    const first = deferred<ReturnType<typeof answerWith>>();
    const second = deferred<ReturnType<typeof answerWith>>();
    const replies = [first.promise, second.promise];
    serve({ "POST /api/location/search": () => replies.shift() });
    mount();
    await pasteInto(search(), query);
    await user.click(button(copy.searchButton));
    await user.type(search(), "x");
    await user.click(button(copy.searchButton));
    second.resolve(answerWith("new"));
    await flush();
    first.resolve(answerWith("old"));
    await flush();
    await screen.findAllByRole("option", { name: "new" });
    expect(screen.getAllByRole("option", { name: /new|old/ }).map((o) => o.textContent)).toEqual(["new"]);
    expect(listed()).not.toContain("old");
  });
});

describe("the city-centre default", () => {
  it("asks the server nothing: its reach state stays idle", () => {
    serve({});
    mount();
    expect(text()).toContain(copy.centreStatus(HOME));
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });
});

describe("a failed paste of coordinates", () => {
  it("keeps the earlier pick and says so", async () => {
    serve({ "POST /api/location/resolve": () => inArea });
    mount(earlier);
    await settleFirstCheck();
    await pasteInto(coords(), "hello");
    await user.click(button(copy.coordsButton));
    expect(changes).toEqual([]);
    expect(alerts()).toEqual([coordsHelp(earlier.label)]);
  });

  it("keeps saying so while the user edits, and says nothing about a kept choice when there was none", async () => {
    serve({ "POST /api/location/resolve": () => inArea });
    mount(earlier);
    await settleFirstCheck();
    await pasteInto(coords(), "hello");
    await user.click(button(copy.coordsButton));
    await pasteInto(coords(), "hello 2");
    expect(alerts().join(" ")).toContain(pickLabel(earlier, HOME));
    expect(alerts().join(" ")).toContain("kept");
    cleanup();
    mount();
    await pasteInto(coords(), "hello");
    await user.click(button(copy.coordsButton));
    expect(alerts()).toEqual([COORDS_HELP]);
  });
});

describe("a new location attempt after an out-of-area pick", () => {
  beforeEach(async () => {
    serve({ "POST /api/location/resolve": () => outOfArea, "POST /api/location/search": () => answerWith("x") });
    mount(refused);
    await settleFirstCheck();
  });

  it("starts with the out-of-area alert on screen", () => {
    expect(alerts()).toContain(reachLine(outOfArea));
  });

  it("a paste, even a failed one, drops the out-of-area pick so no old alert or 'kept' line stays", async () => {
    await pasteInto(coords(), "hello");
    await user.click(button(copy.coordsButton));
    expect(changes).toContainEqual({ pick: undefined });
  });

  it("the failed paste's message does not claim the dropped pick is kept", async () => {
    await pasteInto(coords(), "hello");
    await user.click(button(copy.coordsButton));
    expect(alerts()).toContain(COORDS_HELP);
    expect(alerts().join(" ")).not.toContain("kept");
  });

  it("a GPS try drops it", async () => {
    vi.stubGlobal("navigator", { ...navigator, geolocation: { getCurrentPosition: () => undefined } });
    await user.click(button(copy.gps));
    expect(changes).toContainEqual({ pick: undefined });
  });

  it("a search drops it", async () => {
    await pasteInto(search(), query);
    await user.click(button(copy.searchButton));
    await flush();
    expect(changes).toContainEqual({ pick: undefined });
  });
});

describe("a place in area", () => {
  it("is not dropped by a failed paste", async () => {
    serve({ "POST /api/location/resolve": () => inArea });
    mount(earlier);
    await settleFirstCheck();
    await pasteInto(coords(), "hello");
    await user.click(button(copy.coordsButton));
    expect(changes).toEqual([]);
  });
});
