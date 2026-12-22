import { describe, expect, it } from "vitest";

import { addressCounter, coordsProblem, geoFailure, isCentreLabel, pickBody, pickLabel, reachLine } from "@/components/location-state";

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
    expect(reachLine({ serviceable: false, nearest_city: "Pune", distance_km: 41 })).toBe("We do not deliver here yet. Nearest is Pune, 41 km away.");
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

describe("isCentreLabel", () => {
  it("is true only for the city-centre label of that city", () => {
    expect(isCentreLabel("Pune city centre", "Pune")).toBe(true);
    expect(isCentreLabel("Pune city centre", "Mumbai")).toBe(false);
    expect(isCentreLabel("Current location, Pune", "Pune")).toBe(false);
    expect(isCentreLabel("Indiranagar, Bengaluru", "Bengaluru")).toBe(false);
  });
});
