import { describe, expect, it } from "vitest";

import { outOfAreaMessage } from "@/core/out-of-area";
import { CENTRE_ASK, reachLine, ownPlace, savedReachLine, sampleTimesNote } from "@/components/location-state";

describe("outOfAreaMessage", () => {
  it("says the spot is not served, how far the closest restaurant is from it, the radius and what to do", () => {
    const m = outOfAreaMessage({ city: "Delhi", distanceKm: 62, radiusKm: 15 });
    expect(m).toBe(
      "We do not deliver to this spot yet. The closest Twiggy restaurant is 62 km away, in Delhi. We deliver within 15 km. Try another address, or look around Delhi with a sample address.",
    );
    expect(m).not.toMatch(/use the city centre/i);
  });
  it("is the line the picker shows", () => {
    expect(reachLine({ serviceable: false, nearest_city: "Delhi", distance_km: 62, delivery_radius_km: 15 })).toBe(outOfAreaMessage({ city: "Delhi", distanceKm: 62, radiusKm: 15 }));
  });
});

describe("the saved place line", () => {
  const pod = { restaurants_in_reach: 18, nearest_restaurant: { name: "Dosa Camp", distance_km: 1.2 }, fastest_eta_min: 24 };
  it("shows no count, distance or time for the city-centre default, only a request to set an own place", () => {
    const line = savedReachLine({ is_default: true, city: "Bengaluru" }, pod);
    expect(line).toBe(CENTRE_ASK);
    expect(line).not.toMatch(/\d/);
  });
  it("keeps the numbers for the user's own place", () => {
    expect(savedReachLine({ is_default: false, city: "Bengaluru" }, pod)).toContain("18 restaurants deliver here. Nearest: Dosa Camp, 1.2 km. Fastest about 24 min.");
  });
  it("a search pick named like the centre is still the user's own place", () => {
    expect(savedReachLine({ is_default: false, city: "Bengaluru" }, pod)).toContain("18 restaurants");
  });
  it("only an own place is measured", () => {
    expect(ownPlace(undefined)).toBe(false);
    expect(ownPlace({ source: "centre" })).toBe(false);
    expect(ownPlace({ source: "gps", lat: 1, lng: 2 })).toBe(true);
  });
});

describe("times in chat", () => {
  it("say they are for the sample address while the place is the default, and say nothing for an own place", () => {
    expect(sampleTimesNote({ is_default: true, city: "Pune" })).toBe("Times are for the sample address in the middle of Pune. Set your own place for real times.");
    expect(sampleTimesNote({ is_default: false, city: "Pune" })).toBeUndefined();
  });
});
