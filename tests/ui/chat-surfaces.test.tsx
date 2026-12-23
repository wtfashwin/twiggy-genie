import { readFileSync } from "node:fs";
import type { UIMessage } from "ai";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { CartPanelView } from "@/components/chat/cart-panel";
import { OrderTrackerView, cancelAndRefresh } from "@/components/chat/order-tracker";
import { PreviewCard } from "@/components/chat/preview-card";
import { argSummary, outcome, traceLabel, type ToolView } from "@/components/chat/parts";
import { cartNotes, inputExample, isStale, pendingPreviewIndex } from "@/components/chat/page-rules";
import { ToolTrace } from "@/components/chat/tool-trace";
import type { CartView, OrderView, Preview } from "@/core/schemas";

const msg = (...tools: { name: string; ok?: boolean }[]): UIMessage =>
  ({
    id: "m",
    role: "assistant",
    parts: tools.map((t, i) => ({ type: `tool-${t.name}`, toolCallId: `c${i}`, state: "output-available", input: {}, output: { isError: !(t.ok ?? true), structuredContent: {} } })),
  }) as unknown as UIMessage;
const text = { id: "t", role: "user", parts: [{ type: "text", text: "yes" }] } as UIMessage;

describe("stale summaries", () => {
  it("only the newest summary that no order answered can be stale", () => {
    expect(pendingPreviewIndex([text, msg({ name: "preview_order" }), text])).toBe(1);
    expect(pendingPreviewIndex([msg({ name: "preview_order" }), msg({ name: "place_order" })])).toBe(-1);
    expect(pendingPreviewIndex([msg({ name: "preview_order" }), msg({ name: "place_order", ok: false })])).toBe(0);
    expect(pendingPreviewIndex([msg({ name: "preview_order" }), msg({ name: "preview_order" })])).toBe(1);
    expect(pendingPreviewIndex([msg({ name: "preview_order" }), msg({ name: "place_order" }), msg({ name: "preview_order" })])).toBe(2);
  });

  it("isStale needs a cart edit after the message and the message to be the pending one", () => {
    expect(isStale(1, 3, 1)).toBe(true);
    expect(isStale(1, 1, 1)).toBe(false); // edited before the summary was shown
    expect(isStale(0, 3, 1)).toBe(false); // answered or superseded
    expect(isStale(1, 3, -1)).toBe(false);
  });
});

describe("message box example", () => {
  it("names a dish the city serves, or asks a plain question, never a fixed dish", () => {
    expect(inputExample("Paneer Tikka")).toBe("e.g. Paneer Tikka");
    expect(inputExample("Chole Bhature (Combo)")).toBe("e.g. Chole Bhature");
    expect(inputExample(undefined)).not.toMatch(/biryani/i);
  });
});

const cart = (r: Record<string, unknown>, notes: string[] = []) =>
  ({ restaurant: { restaurant_id: "R1", name: "Spice Hut", is_open: true, can_order: true, ...r }, items: [{ dish_id: "D1", name: "Dosa", qty: 1, price_inr: 100, spice_level: 1 }], total_inr: 100, eta: { total_minutes: 24 }, constraints: {}, notes }) as unknown as CartView;

describe("cart panel notes and busy state", () => {
  it("a closed restaurant gets a plain next step, no tool name and no ETA", () => {
    const c = cart({ is_open: false, can_order: false }, ["Spice Hut is closed. Fix this before preview_order."]);
    expect(cartNotes(c)).toEqual(["Spice Hut is closed right now and cannot take orders. Pick a dish from an open restaurant instead."]);
    const html = renderToStaticMarkup(<CartPanelView cart={c} onChange={() => undefined} onClear={() => undefined} onRefresh={() => undefined} />);
    expect(html).not.toContain("preview_order");
    expect(html).not.toContain("~24 min");
  });

  it("an open restaurant keeps the ETA and loses only the tool name from a note", () => {
    const c = cart({}, ["Too much. Fix this before preview_order."]);
    expect(cartNotes(c)).toEqual(["Too much."]);
    expect(renderToStaticMarkup(<CartPanelView cart={c} onChange={() => undefined} onClear={() => undefined} onRefresh={() => undefined} />)).toContain("~24 min");
  });

  it("Clear is disabled while a change is saving", () => {
    const html = (busy: boolean) => renderToStaticMarkup(<CartPanelView cart={cart({})} busy={busy} onChange={() => undefined} onClear={() => undefined} onRefresh={() => undefined} />);
    expect(html(true)).toMatch(/<button[^>]*disabled=""[^>]*>Clear<\/button>/);
    expect(html(false)).not.toMatch(/<button[^>]*disabled=""[^>]*>Clear<\/button>/);
  });
});

describe("preview card note", () => {
  const preview = { restaurant: { restaurant_id: "R1", name: "Spice Hut" }, items: [], total_inr: 0, eta: { prep_minutes: 1, travel_minutes: 1, total_minutes: 2, distance_km: 1 }, deliver_to: { label: "Home" }, warnings: [], requires_reconfirmation: false } as unknown as Preview;
  it("shows the stale line only when told the card is stale", () => {
    expect(renderToStaticMarkup(<PreviewCard preview={preview} active={false} stale onConfirm={() => undefined} onEdit={() => undefined} />)).toContain("Your cart changed");
    expect(renderToStaticMarkup(<PreviewCard preview={preview} active={false} onConfirm={() => undefined} onEdit={() => undefined} />)).not.toContain("Your cart changed");
  });
});

describe("tool chip", () => {
  const view = { id: "c", name: "place_order", state: "output-available", input: { confirmation_id: "cnf_123456789abcdef", reconfirmed: true }, byApp: true, result: { structuredContent: { order_id: "ord_1" } } } as ToolView;
  it("hides the confirmation id and wraps instead of overflowing", () => {
    expect(argSummary(view)).toBe("reconfirmed");
    expect(outcome(view)).not.toContain("ord_");
    const html = renderToStaticMarkup(<ToolTrace view={view} />);
    expect(html.slice(0, html.indexOf("</summary>"))).not.toContain("cnf_");
    expect(html).toMatch(/<summary[^>]*flex-wrap/);
  });
});

describe("cancel", () => {
  it("a failed refresh after a good cancel is not reported as a failed cancel", async () => {
    const calls: string[] = [];
    const request = vi.fn(async (path: string) => {
      calls.push(path);
      if (path.endsWith("/cancel")) return {};
      throw new Error("offline");
    });
    const show = vi.fn();
    expect(await cancelAndRefresh("ord_1", show, request as never)).toBeUndefined();
    expect(show).not.toHaveBeenCalled();
    expect(calls).toEqual(["/api/orders/ord_1/cancel", "/api/orders/ord_1"]);
  });

  it("a failed cancel returns the message", async () => {
    const request = vi.fn(async () => {
      throw new Error("Too late to cancel.");
    });
    expect(await cancelAndRefresh("ord_1", vi.fn(), request as never)).toBe("Too late to cancel.");
  });

  it("the status line can take focus once the cancel buttons are gone", () => {
    const view = { order_id: "o", status: "CANCELLED", timeline: [], eta_minutes: 0, eta_remaining_minutes: 0, minutes_are_simulated: true, seconds_per_minute: 6, can_cancel: false, refund_if_cancelled_now_inr: 0, restaurant: { restaurant_id: "r", name: "X" }, items: [], total_inr: 10, refund_inr: 10, placed_at: "2026-12-23T10:00:00.000Z" } as unknown as OrderView;
    expect(renderToStaticMarkup(<OrderTrackerView view={view} />)).toMatch(/<span[^>]*tabindex="-1"[^>]*>Cancelled\. Refund/);
  });
});

describe("order phrasing and message row", () => {
  it("a placed order reads as one plain phrase, and a failed or running one keeps the working words", () => {
    expect(traceLabel("place_order", true)).toBe("Order placed");
    expect(traceLabel("place_order", false)).toBe("Placing your order");
    expect(traceLabel("view_cart", true)).toBe("Checking your cart");
  });

  it("the message row wraps so the example fits on one line at 375px, and the refresh note has its own line", () => {
    const page = readFileSync("src/app/chat/page.tsx", "utf8");
    expect(page).toMatch(/<form\s+className="flex flex-wrap/);
    expect(page).toContain("min-w-full");
    expect(renderToStaticMarkup(<CartPanelView cart={undefined} onChange={() => undefined} onClear={() => undefined} onRefresh={() => undefined} />)).toMatch(/<p>Updates from other AI clients/);
  });
});
