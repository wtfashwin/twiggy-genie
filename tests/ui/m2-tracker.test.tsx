import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { OrderView } from "@/core/schemas";
import { OrderTrackerView, TrackerNotice, etaFacts, visibleNote } from "@/components/chat/order-tracker";

const base = {
  order_id: "ord_1",
  status: "PREPARING",
  timeline: [{ status: "PLACED", at: "2026-12-23T10:00:00.000Z" }],
  eta_minutes: 30,
  expected_delivery_at: "2026-12-23T10:03:00.000Z",
  minutes_are_simulated: true,
  seconds_per_minute: 6,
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
  it("at demo speed it says so first, in plain words, and shows only one clock", () => {
    expect(etaFacts(base)).toEqual({ quoteMinutes: 30, expectedAt: "2026-12-23T10:03:00.000Z", secondsPerMinute: 6, demo: true });
    const html = show(base);
    expect(html).toContain("Demo speed: 1 minute passes in 6 seconds.");
    expect(html.indexOf("Demo speed")).toBeLessThan(html.indexOf("Quoted 30 min"));
    expect(html).not.toContain("Arrives about");
    expect(html).not.toContain("faster than real time");
  });

  it("at real speed it shows the quote and the arrival time and no demo line", () => {
    for (const seconds_per_minute of [60, 55]) {
      const v = { ...base, seconds_per_minute } as OrderView;
      expect(etaFacts(v)?.demo).toBe(false);
      const html = show(v);
      expect(html).toContain("Quoted 30 min");
      expect(html).toContain("Arrives about");
      expect(html).not.toContain("Demo speed");
    }
  });

  it("the status is announced in a live region that names the new state", () => {
    const html = show(base);
    expect(html).toMatch(/<p[^>]*role="status"[^>]*>Order is now Preparing<\/p>/);
  });

  it("the five steps stack in a list on a phone and sit in a row from sm up", () => {
    const html = show(base);
    expect(html).toContain("sm:grid-cols-5");
    expect(html).not.toMatch(/class="grid grid-cols-5/);
  });

  it("cancel asks once in plain words, with Keep and Cancel, and says Cancelling while it runs", () => {
    const ask = renderToStaticMarkup(<OrderTrackerView view={base} confirming />);
    expect(ask).toContain("Cancel this order? You get ₹100 back, not ₹300.");
    expect(ask).toContain("Keep order");
    expect(ask).toContain("Yes, cancel");
    const full = renderToStaticMarkup(<OrderTrackerView view={{ ...base, refund_if_cancelled_now_inr: 300 } as OrderView} confirming />);
    expect(full).toContain("You get all ₹300 back.");
    expect(renderToStaticMarkup(<OrderTrackerView view={base} confirming cancelling />)).toContain("Cancelling…");
    expect(show(base)).not.toContain("Keep order");
  });

  it("the connecting card is a live region, and a problem on it is an alert", () => {
    expect(renderToStaticMarkup(<TrackerNotice text="Connecting to order o1…" />)).toContain('role="status"');
    const bad = renderToStaticMarkup(<TrackerNotice text="Lost connection." problem />);
    expect(bad).toContain('role="alert"');
    expect(bad).not.toContain("text-stone-500");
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

  it("uses the pace the server reports, not a ratio of rounded times", () => {
    const v = { ...base, eta_minutes: 7, seconds_per_minute: 0.5, expected_delivery_at: "2026-12-23T10:00:01.000Z" } as OrderView;
    expect(etaFacts(v)?.secondsPerMinute).toBe(0.5);
  });

  it("a cancel failure is shown only at the status it happened at", () => {
    const note = { text: "Too late", status: "PREPARING" };
    expect(visibleNote(note, "PREPARING")).toBe("Too late");
    expect(visibleNote(note, "OUT_FOR_DELIVERY")).toBeUndefined();
    expect(visibleNote(undefined, "PREPARING")).toBeUndefined();
  });
});
