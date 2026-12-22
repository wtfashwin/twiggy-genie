import { describe, expect, it, vi } from "vitest";

import { GEOLOCATION_TIMEOUT_MS, GEOLOCATION_WATCHDOG_MARGIN_MS } from "@/core/constants";

import { addressCounter, coordsProblem, geoFailure, pickBody, pickLabel, reachLine, requestPosition } from "@/components/location-state";

describe("reachLine", () => {
  it("writes the full line", () => {
    expect(reachLine({ serviceable: true, city: "Bengaluru", restaurants_in_reach: 18, nearest_restaurant: { name: "Dosa Camp", distance_km: 1.2 }, fastest_eta_min: 24 })).toBe(
      "18 restaurants deliver here. Nearest: Dosa Camp, 1.2 km. Fastest about 24 min.",
    );
  });
  it("leaves out what the server left out", () => {
    expect(reachLine({ serviceable: true, city: "Pune", restaurants_in_reach: 1 })).toBe("1 restaurant delivers here.");
    expect(reachLine({ serviceable: true, city: "Pune", restaurants_in_reach: 0 })).toBe("No restaurants deliver here yet.");
  });
  it("explains an out of area point", () => {
    expect(reachLine({ serviceable: false, nearest_city: "Pune", distance_km: 41, delivery_radius_km: 15 })).toContain("The closest Twiggy restaurant is 41 km away, in Pune. We deliver within 15 km.");
  });
});

describe("labels and bodies", () => {
  it("names a pick the way the server will", () => {
    expect(pickLabel({ source: "centre" }, "Pune")).toBe("Pune city centre");
    expect(pickLabel({ source: "gps", lat: 1, lng: 2 }, "Pune")).toBe("Current location, Pune");
    expect(pickLabel({ source: "pasted", lat: 1, lng: 2 }, "Pune")).toBe("Pinned location, Pune");
    expect(pickLabel({ source: "search", lat: 1, lng: 2, label: "Indiranagar" }, "Pune")).toBe("Indiranagar");
  });
  it("omits location when the user picked nothing, and blank address lines", () => {
    expect(pickBody(undefined)).toEqual({});
    expect(pickBody({ source: "centre" })).toEqual({ location: { source: "centre" } });
  });
});

describe("helpers", () => {
  it("checks pasted coordinates", () => {
    expect(coordsProblem("")).toBeUndefined();
    expect(coordsProblem("12.9716, 77.5946")).toBeUndefined();
    expect(coordsProblem("hello")).toMatch(/latitude/i);
    expect(coordsProblem("95, 10")).toMatch(/latitude/i);
    expect(coordsProblem("hello", "Current location, Pune")).toBe("Type latitude and longitude, like 12.9716, 77.5946. Your earlier choice, Current location, Pune, is kept.");
    expect(coordsProblem("12.9716, 77.5946", "Current location, Pune")).toBeUndefined();
  });
  it("maps geolocation error codes", () => {
    expect(geoFailure(1)).toBe("denied");
    expect(geoFailure(2)).toBe("unavailable");
    expect(geoFailure(3)).toBe("timeout");
    expect(geoFailure(99)).toBe("unavailable");
  });
  it("shows the counter only near the limit", () => {
    expect(addressCounter(10)).toBeUndefined();
    expect(addressCounter(150)).toBe("150 of 200");
  });
});

import { ApiError } from "@/components/api";
import { isEmailTaken, loginHref, outOfAreaCity } from "@/components/form-errors";

describe("form errors", () => {
  it("spots a taken email", () => {
    expect(isEmailTaken(new ApiError("An account with this email already exists. Log in instead.", "INVALID_INPUT", 400))).toBe(true);
    expect(isEmailTaken(new ApiError("Use at least 8 characters", "INVALID_INPUT", 400))).toBe(false);
    expect(isEmailTaken(new Error("x"))).toBe(false);
  });
  it("reads the nearest city from a 422", () => {
    expect(outOfAreaCity(new ApiError("We do not deliver here yet.", "OUT_OF_DELIVERY_AREA", 422, { nearest_city: "Pune" }))).toBe("Pune");
    expect(outOfAreaCity(new ApiError("x", "OUT_OF_DELIVERY_AREA", 422, { nearest_city: "Atlantis" }))).toBeUndefined();
    expect(outOfAreaCity(new ApiError("x", "INVALID_INPUT", 400, { nearest_city: "Pune" }))).toBeUndefined();
  });
  it("builds the login link with the email", () => {
    expect(loginHref("a+b@x.com")).toBe("/login?email=a%2Bb%40x.com");
    expect(loginHref("")).toBe("/login");
  });
});


describe("requestPosition", () => {
  it("says timeout when the browser never answers, and ignores a late answer", () => {
    vi.useFakeTimers();
    const done = vi.fn();
    let ok: PositionCallback = () => undefined;
    requestPosition({ getCurrentPosition: (s) => void (ok = s) }, done);
    vi.advanceTimersByTime(GEOLOCATION_TIMEOUT_MS + GEOLOCATION_WATCHDOG_MARGIN_MS);
    expect(done).toHaveBeenCalledExactlyOnceWith({ ok: false, failure: "timeout" });
    ok({ coords: { latitude: 1, longitude: 2 } } as GeolocationPosition);
    expect(done).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
  it("answers once with the position and stops the timer", () => {
    vi.useFakeTimers();
    const done = vi.fn();
    requestPosition({ getCurrentPosition: (s) => s({ coords: { latitude: 12.9, longitude: 77.6 } } as GeolocationPosition) }, done);
    vi.advanceTimersByTime(60_000);
    expect(done).toHaveBeenCalledExactlyOnceWith({ ok: true, lat: 12.9, lng: 77.6 });
    vi.useRealTimers();
  });
  it("maps a denied answer", () => {
    const done = vi.fn();
    requestPosition({ getCurrentPosition: (_s, e) => e?.({ code: 1 } as GeolocationPositionError) }, done);
    expect(done).toHaveBeenCalledExactlyOnceWith({ ok: false, failure: "denied" });
  });
});

import { blockedAfterChange, placeLines } from "@/components/location-state";

describe("blockedAfterChange", () => {
  it("keeps Save held through an address-line edit and until the place changes", () => {
    expect(blockedAfterChange(true, { addressLine: "12 Main" })).toBe(true);
    expect(blockedAfterChange(true, { city: "Pune" })).toBe(false);
    expect(blockedAfterChange(true, { pick: undefined })).toBe(false);
  });
});

describe("placeLines", () => {
  it("shows the sample-address note only when no picker is open and nothing is pending", () => {
    expect(placeLines({ isDefault: true, open: false, pending: undefined })).toEqual({ centreNote: true, pending: false });
    expect(placeLines({ isDefault: true, open: true, pending: undefined }).centreNote).toBe(false);
    expect(placeLines({ isDefault: true, open: false, pending: "X" }).centreNote).toBe(false);
  });
  it("says the pending place once: the open picker already says it", () => {
    expect(placeLines({ isDefault: false, open: true, pending: "X" }).pending).toBe(false);
    expect(placeLines({ isDefault: false, open: false, pending: "X" }).pending).toBe(true);
  });
});

import { closePickerForm, type Pick } from "@/components/location-state";

describe("closePickerForm", () => {
  type F = { city: string; pick?: Pick; addressLine: string };
  const base: F = { city: "Bengaluru", pick: undefined, addressLine: "12 Main" };
  const form: F = { city: "Delhi", pick: { source: "pasted", lat: 28.98, lng: 77.71 }, addressLine: "34 Side" };
  it("while Save is held it drops the place pick, keeps the saved place and the other edits, and says so", () => {
    const r = closePickerForm(form, base, true);
    expect(r.form).toEqual({ city: "Bengaluru", pick: undefined, addressLine: "34 Side" });
    expect(r.dropped).toBe(true);
  });
  it("otherwise it changes nothing", () => {
    const r = closePickerForm(form, base, false);
    expect(r.form).toBe(form);
    expect(r.dropped).toBe(false);
  });
});
