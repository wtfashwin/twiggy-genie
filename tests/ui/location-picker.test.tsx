import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { IDLE_SEARCH, LocationPickerView, type Handlers, type ViewState } from "@/components/location-picker";

const n = () => undefined;
const on: Handlers = { onCity: n, onGps: n, onQ: n, onSearch: n, onSearchKey: () => false, onResult: n, onCoords: n, onCoordsApply: n, onAddress: n, onCentre: n };
const base: ViewState = { gps: "idle", reach: { kind: "idle" }, q: "", search: IDLE_SEARCH, active: -1, coords: "" };
const html = (patch: Partial<ViewState> = {}, addressLine = "") => renderToStaticMarkup(<LocationPickerView city="Bengaluru" addressLine={addressLine} state={{ ...base, ...patch }} on={on} />);

describe("location picker states", () => {
  it("starts at the city centre with the reason under the GPS button and no permission asked", () => {
    const h = html();
    expect(h).toContain("Choose a place");
    expect(h).toContain("Delivering to the sample address in the middle of Bengaluru.");
    expect(h).toContain("Set your own place to see which restaurants deliver to you and how fast.");
    expect(h).toContain('aria-live="polite"');
    expect(h).toContain("Your position is sent to Twiggy only. No map service sees it.");
    expect(h).toContain("Search sends only the text you type to Photon (OpenStreetMap data).");
    expect(h).toContain("Use a sample address in Bengaluru");
  });
  it("shows the live reach line", () => {
    const h = html({ reach: { kind: "ok", reach: { serviceable: true, city: "Bengaluru", restaurants_in_reach: 18, nearest_restaurant: { name: "Dosa Camp", distance_km: 1.2 }, fastest_eta_min: 24 } } });
    expect(h).toContain("18 restaurants deliver here. Nearest: Dosa Camp, 1.2 km. Fastest about 24 min.");
  });
  it("asking disables the GPS button", () => {
    const h = html({ gps: "asking" });
    expect(h).toContain("Finding you…");
    expect(h).toMatch(/disabled=""[^>]*aria-busy="true"|aria-busy="true"[^>]*disabled=""/);
  });
  it.each([["denied", "blocked"], ["unavailable", "could not find"], ["timeout", "too long"]] as const)("gps %s shows an alert", (gps, text) => {
    const h = html({ gps });
    expect(h).toContain('role="alert"');
    expect(h).toContain(text);
  });
  it("lists search results as a listbox with attribution", () => {
    const h = html({ q: "indira", search: { status: "done", providerOk: true, attribution: "Search by Photon. Map data © OpenStreetMap contributors.", results: [{ label: "Indiranagar", lat: 1, lng: 2 }, { label: "Indira Nagar 2", lat: 1, lng: 2 }] }, active: 0 });
    expect(h).toContain('role="listbox"');
    expect(h).toContain('role="option"');
    expect(h).toContain('aria-selected="true"');
    expect(h).toContain("Search by Photon.");
  });
  it("explains empty and down search", () => {
    expect(html({ search: { status: "done", providerOk: true, results: [] } })).toContain("No match.");
    expect(html({ search: { status: "done", providerOk: false, results: [] } })).toContain("Search is unavailable. Use my location, paste coordinates, or use a sample address.");
  });
  it("out of area offers the nearest centre in one button", () => {
    const h = html({ reach: { kind: "ok", reach: { serviceable: false, nearest_city: "Pune", distance_km: 41, delivery_radius_km: 15 } } });
    expect(h).toContain("We do not deliver to this spot yet. The closest Twiggy restaurant is 41 km away, in Pune. We deliver within 15 km.");
    expect(h).not.toContain("Use the city centre instead");
    expect(h).toContain("Look around Pune (sample address)");
  });
  it("out of area says the message once, in the alert", () => {
    const h = html({ reach: { kind: "ok", reach: { serviceable: false, nearest_city: "Pune", distance_km: 41, delivery_radius_km: 15 } } });
    expect(h.split("We do not deliver to this spot yet").length - 1).toBe(1);
  });
  it("out of area shows no 'Chosen' line and no second, opposite city-centre button", () => {
    const h = html({ label: "Current location, Bengaluru", reach: { kind: "ok", reach: { serviceable: false, nearest_city: "Pune", distance_km: 41, delivery_radius_km: 15 } } });
    expect(h).not.toContain("Chosen:");
    expect(h).not.toContain("Use a sample address in Bengaluru");
    expect(h).toContain("Look around Pune (sample address)");
  });
  it("in area still shows the chosen label and the dropdown city centre", () => {
    const h = html({ label: "Pinned location, Bengaluru" });
    expect(h).toContain("Chosen: Pinned location, Bengaluru");
    expect(h).toContain("Use a sample address in Bengaluru");
  });
  it("shows a coordinates error and the address counter near the limit", () => {
    expect(html({ coordsError: "Type latitude and longitude, like 12.9716, 77.5946." })).toContain('aria-invalid="true"');
    expect(html({}, "x".repeat(160))).toContain("160 of 200");
    expect(html({}, "x")).not.toContain("1 of 200");
  });
  it("labels every input visibly", () => {
    const h = html();
    for (const t of ["Search your area or landmark", "Or paste coordinates", "Flat, house, street or landmark (optional)"]) expect(h).toContain(t);
  });
});
