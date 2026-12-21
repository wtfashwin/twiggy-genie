import { describe, expect, it } from "vitest";

import { computeEta, haversineKm, travelMinutes } from "@/core/eta";
import { computeTotals, reconfirmReasons } from "@/core/pricing";
import { buildSchedule, deriveStatus } from "@/core/simulator";

describe("eta", () => {
  it("measures great-circle distance", () => {
    expect(haversineKm({ lat: 12.97, lng: 77.59 }, { lat: 12.97, lng: 77.59 })).toBe(0);
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111.2, 1);
  });

  it("charges 3 minutes per km, rounded up", () => {
    expect(travelMinutes(2.1)).toBe(7);
    expect(travelMinutes(0)).toBe(0);
  });

  it("uses the longest prep time plus travel", () => {
    const eta = computeEta([10, 25, 15], { lat: 0, lng: 0 }, { lat: 0.018, lng: 0 });
    expect(eta.prepMinutes).toBe(25);
    expect(eta.distanceKm).toBe(2);
    expect(eta.travelMinutes).toBe(7);
    expect(eta.totalMinutes).toBe(32);
  });
});

describe("pricing", () => {
  it("totals integer rupees with free delivery", () => {
    expect(computeTotals([{ priceInr: 184, qty: 10 }, { priceInr: 92, qty: 1 }])).toEqual({
      subtotalInr: 1932,
      deliveryFeeInr: 0,
      totalInr: 1932,
    });
  });

  it("needs reconfirmation strictly above ₹2,000", () => {
    expect(reconfirmReasons(2000, null)).toEqual([]);
    expect(reconfirmReasons(2001, null)).toEqual(["above_2000"]);
  });

  it("needs reconfirmation over the profile budget (intent 5: ₹1,840 vs ₹400)", () => {
    expect(reconfirmReasons(1840, 400)).toEqual(["over_budget"]);
    expect(reconfirmReasons(2340, 400)).toEqual(["above_2000", "over_budget"]);
    expect(reconfirmReasons(350, 400)).toEqual([]);
  });
});

describe("simulator", () => {
  const placed = new Date("2026-12-21T12:00:00.000Z");
  const schedule = buildSchedule(placed, 20, 10, 6); // 6 real seconds per simulated minute
  const at = (seconds: number) => new Date(placed.getTime() + seconds * 1000);

  it("lays out the lifecycle in simulated minutes", () => {
    expect(schedule.acceptedAt).toBe("2026-12-21T12:00:06.000Z");
    expect(schedule.preparingAt).toBe("2026-12-21T12:00:12.000Z");
    expect(schedule.outForDeliveryAt).toBe("2026-12-21T12:02:12.000Z");
    expect(schedule.deliveredAt).toBe("2026-12-21T12:03:12.000Z");
  });

  it.each([
    [0, "PLACED", true, 1],
    [6, "ACCEPTED", true, 1],
    [30, "PREPARING", true, 0.5],
    [140, "OUT_FOR_DELIVERY", false, 0],
    [500, "DELIVERED", false, 0],
  ] as const)("at +%ss the order is %s", (seconds, status, canCancel, refund) => {
    const derived = deriveStatus(schedule, at(seconds));
    expect(derived.status).toBe(status);
    expect(derived.canCancel).toBe(canCancel);
    expect(derived.refundShareIfCancelled).toBe(refund);
  });

  it("counts down the remaining simulated minutes", () => {
    expect(deriveStatus(schedule, at(0)).etaRemainingMinutes).toBe(32);
    expect(deriveStatus(schedule, at(500)).etaRemainingMinutes).toBe(0);
  });

  it("freezes the timeline at cancellation", () => {
    const derived = deriveStatus(schedule, at(500), at(20));
    expect(derived.status).toBe("CANCELLED");
    expect(derived.timeline.map((t) => t.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "CANCELLED"]);
    expect(derived.canCancel).toBe(false);
  });
});
