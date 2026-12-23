import { describe, expect, it } from "vitest";

import { computeEta, haversineKm, travelMinutes } from "@/core/eta";
import { computeTotals, describeReconfirm, reconfirmReasons } from "@/core/pricing";
import { DEFAULT_RULES } from "@/core/rules";
import { MIN_DELIVERY_MINUTES, buildSchedule, deriveStatus, msUntilNextChange } from "@/core/simulator";

const PER_KM = DEFAULT_RULES.travelMinutesPerKm;
const HIGH = DEFAULT_RULES.highValueThresholdInr;

describe("eta", () => {
  it("measures great-circle distance", () => {
    expect(haversineKm({ lat: 12.97, lng: 77.59 }, { lat: 12.97, lng: 77.59 })).toBe(0);
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111.2, 1);
  });

  it("charges 3 minutes per km, rounded up", () => {
    expect(travelMinutes(2.1, PER_KM)).toBe(7);
    expect(travelMinutes(0, PER_KM)).toBe(0);
    expect(travelMinutes(2.1, 1.5)).toBe(4);
  });

  it("uses the longest prep time plus travel", () => {
    const eta = computeEta([10, 25, 15], { lat: 0, lng: 0 }, { lat: 0.018, lng: 0 }, PER_KM);
    expect(eta.prepMinutes).toBe(25);
    expect(eta.distanceKm).toBe(2);
    expect(eta.travelMinutes).toBe(7);
    expect(eta.totalMinutes).toBe(32);
  });
});

describe("eta floor", () => {
  it("never quotes less than the lifecycle needs", () => {
    const here = { lat: 0, lng: 0 };
    expect(computeEta([1], here, here, PER_KM).totalMinutes).toBe(MIN_DELIVERY_MINUTES);
    expect(computeEta([], here, here, PER_KM).totalMinutes).toBe(MIN_DELIVERY_MINUTES);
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
    expect(reconfirmReasons(2000, null, HIGH)).toEqual([]);
    expect(reconfirmReasons(2001, null, HIGH)).toEqual(["high_value"]);
  });

  it("needs reconfirmation over the profile budget (intent 5: ₹1,840 vs ₹400)", () => {
    expect(reconfirmReasons(1840, 400, HIGH)).toEqual(["over_budget"]);
    expect(reconfirmReasons(2340, 400, HIGH)).toEqual(["high_value", "over_budget"]);
    expect(reconfirmReasons(350, 400, HIGH)).toEqual([]);
  });

  it("follows a configured threshold and names it in the reason", () => {
    expect(reconfirmReasons(1200, null, 1000)).toEqual(["high_value"]);
    expect(describeReconfirm(1200, 500, ["high_value", "over_budget"], 1000)).toBe("₹1200 is above ₹1000 and ₹1200 is over the user's ₹500 budget");
    expect(describeReconfirm(1200, 500, ["high_value", "over_budget"], 1000, "user")).toBe("₹1200 is above ₹1000 and ₹1200 is over your ₹500 budget");
  });
});

describe("simulator", () => {
  const placed = new Date("2026-12-21T12:00:00.000Z");
  const schedule = buildSchedule(placed, 20, 10, 6); // 6 real seconds per simulated minute
  const at = (seconds: number) => new Date(placed.getTime() + seconds * 1000);

  it("lays out the lifecycle in simulated minutes and delivers at the quoted ETA (prep + travel)", () => {
    expect(schedule.acceptedAt).toBe("2026-12-21T12:00:06.000Z");
    expect(schedule.preparingAt).toBe("2026-12-21T12:00:12.000Z");
    expect(schedule.outForDeliveryAt).toBe("2026-12-21T12:02:00.000Z"); // 20 prep minutes
    expect(schedule.deliveredAt).toBe("2026-12-21T12:03:00.000Z"); // + 10 travel minutes = ETA 30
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
    expect(deriveStatus(schedule, at(0)).etaRemainingMinutes).toBe(30);
    expect(deriveStatus(schedule, at(500)).etaRemainingMinutes).toBe(0);
  });

  it("knows when the view next changes, so live tracking can sleep instead of polling", () => {
    expect(msUntilNextChange(schedule, at(0))).toBe(6000);
    expect(msUntilNextChange(schedule, at(1.5))).toBe(4500);
    // Every status change lands on a boundary: from +4s the next change is ACCEPTED at +6s.
    expect(msUntilNextChange(schedule, at(4))).toBe(2000);
    expect(deriveStatus(schedule, at(4 + 2)).status).toBe("ACCEPTED");
    expect(msUntilNextChange(schedule, at(500))).toBe(0);
  });

  it("freezes the timeline at cancellation", () => {
    const derived = deriveStatus(schedule, at(500), at(20));
    expect(derived.status).toBe("CANCELLED");
    expect(derived.timeline.map((t) => t.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "CANCELLED"]);
    expect(derived.canCancel).toBe(false);
  });
});

describe("simulator boundaries", () => {
  const placed = new Date("2026-12-21T12:00:00.000Z");
  const quote = (prep: number, travel: number) => Math.max(prep + travel, MIN_DELIVERY_MINUTES); // what computeEta quotes

  it.each([0, 1, 2, 3, 5].flatMap((p) => [0, 1, 2, 9].map((t) => [p, t] as const)))(
    "prep %i, travel %i: states strictly increase and delivery equals the quote",
    (prep, travel) => {
      const s = buildSchedule(placed, prep, travel, 60);
      const times = [s.placedAt, s.acceptedAt, s.preparingAt, s.outForDeliveryAt, s.deliveredAt].map((t) => Date.parse(t));
      for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(60_000);
      expect((times[4]! - times[0]!) / 60_000).toBe(quote(prep, travel));
      for (let i = 0; i < times.length; i++) {
        expect(deriveStatus(s, new Date(times[i]!)).timeline.length).toBe(i + 1);
      }
    },
  );
});
