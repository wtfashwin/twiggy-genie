import { describe, expect, it } from "vitest";

import { refundInr } from "@/core/pricing";
import { LIFECYCLE, MIN_DELIVERY_MINUTES, buildSchedule, deriveStatus } from "@/core/simulator";

describe("lifecycle floor", () => {
  it("MIN_DELIVERY_MINUTES equals the lifecycle length minus one", () => {
    expect(MIN_DELIVERY_MINUTES).toBe(LIFECYCLE.length - 1);
  });
});

describe("lifecycle timing", () => {
  const placed = new Date("2026-12-23T10:00:00.000Z");
  const SECONDS = 6;

  it("the status index never drops when sampled every simulated minute", () => {
    for (let prep = 1; prep <= 60; prep++) {
      for (let travel = 0; travel <= 60; travel++) {
        const schedule = buildSchedule(placed, prep, travel, SECONDS);
        const total = Math.max(prep + travel, MIN_DELIVERY_MINUTES);
        let last = -1;
        for (let minute = 0; minute <= total + 2; minute++) {
          const now = new Date(placed.getTime() + minute * SECONDS * 1000);
          const index = LIFECYCLE.indexOf(deriveStatus(schedule, now).status as (typeof LIFECYCLE)[number]);
          expect(index).toBeGreaterThanOrEqual(last);
          last = index;
        }
        expect(last).toBe(LIFECYCLE.length - 1);
      }
    }
  });

  it("prep 15 and travel 24 land at minutes 1, 2, 15 and 39", () => {
    const schedule = buildSchedule(placed, 15, 24, SECONDS);
    const minutes = [schedule.acceptedAt, schedule.preparingAt, schedule.outForDeliveryAt, schedule.deliveredAt].map(
      (at) => (new Date(at).getTime() - placed.getTime()) / (SECONDS * 1000),
    );
    expect(minutes).toEqual([1, 2, 15, 39]);
    // 39 simulated minutes at 6 seconds each is 3 minutes 54 seconds.
    expect(39 * SECONDS).toBe(234);
  });
});

describe("refund", () => {
  it("refund is whole rupees with halves rounded up", () => {
    expect(refundInr(101, 0.5)).toBe(51);
    expect(refundInr(100, 0.5)).toBe(50);
    expect(refundInr(1, 0.5)).toBe(1);
    expect(refundInr(333, 1)).toBe(333);
    expect(refundInr(333, 0)).toBe(0);
    for (let total = 1; total <= 500; total++) expect(Number.isInteger(refundInr(total, 0.5))).toBe(true);
  });
});
