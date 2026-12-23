import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { OrderView } from "@/core/schemas";
import { OrderTrackerView, etaFacts, visibleNote } from "@/components/chat/order-tracker";

const base = {
  order_id: "ord_1",
  status: "PREPARING",
  timeline: [{ status: "PLACED", at: "2026-12-23T10:00:00.000Z" }],
  eta_minutes: 30,
  expected_delivery_at: "2026-12-23T10:03:00.000Z",
  eta_remaining_minutes: 20,
  can_cancel: true,
  refund_if_cancelled_now_inr: 100,
  restaurant: { restaurant_id: "r1", name: "Dosa Hub" },
  items: [],
  total_inr: 300,
  deliver_to: { label: "Home", lat: 12.9, lng: 77.6 },
  placed_at: "2026-12-23T10:00:00.000Z",
} as unknown as OrderView;

const show = (v: OrderView) => renderToStaticMarkup(<OrderTrackerView view={v} />);

describe("order tracker times (M2 U1)", () => {
  it("shows the quote and one expected time and says how much faster the demo runs", () => {
    expect(etaFacts(base)).toEqual({ quoteMinutes: 30, expectedAt: "2026-12-23T10:03:00.000Z", secondsPerMinute: 6 });
    const html = show(base);
    expect(html).toContain("Quoted 30 min");
    expect(html).toContain("Arrives about");
    expect(html).toContain("faster than real time");
    expect(html).toContain("1 minute here lasts 6 seconds");
  });

  it("shows no expected time for a cancelled order", () => {
    const v = { ...base, status: "CANCELLED", can_cancel: false, refund_inr: 100 } as OrderView;
    expect(etaFacts(v)).toBeUndefined();
    const html = show(v);
    expect(html).not.toContain("Arrives about");
    expect(html).not.toContain("Quoted");
  });

  it("shows no expected time when the order view does not carry one", () => {
    const v = { ...base, expected_delivery_at: undefined } as OrderView;
    expect(etaFacts(v)).toBeUndefined();
    expect(show(v)).not.toContain("Arrives about");
  });
});

describe("tracker review fixes", () => {
  it("a delivered order shows no quote line", () => {
    const v = { ...base, status: "DELIVERED", can_cancel: false } as OrderView;
    expect(show(v)).not.toContain("Quoted");
  });

  it("rounds the demo pace to two decimals", () => {
    const v = { ...base, eta_minutes: 7, expected_delivery_at: "2026-12-23T10:00:01.000Z" } as OrderView;
    expect(etaFacts(v)?.secondsPerMinute).toBe(0.14);
  });

  it("a cancel failure is shown only at the status it happened at", () => {
    const note = { text: "Too late", status: "PREPARING" };
    expect(visibleNote(note, "PREPARING")).toBe("Too late");
    expect(visibleNote(note, "OUT_FOR_DELIVERY")).toBeUndefined();
    expect(visibleNote(undefined, "PREPARING")).toBeUndefined();
  });
});
