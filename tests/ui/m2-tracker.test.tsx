import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { OrderView } from "@/core/schemas";
import { OrderTrackerView, etaFacts } from "@/components/chat/order-tracker";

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
