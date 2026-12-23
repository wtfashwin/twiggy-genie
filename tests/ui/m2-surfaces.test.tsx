import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { CartView, Preview } from "@/core/schemas";
import { CartPanelView } from "@/components/chat/cart-panel";
import { PreviewCard } from "@/components/chat/preview-card";

vi.mock("next/navigation", () => ({ usePathname: () => "/chat", useRouter: () => ({ replace: () => undefined }) }));

const line = { dish_id: "d1", name: "Masala Dosa", qty: 2, price_inr: 120, line_total_inr: 240, veg_type: "veg", spice_level: 2, allergens: [], prep_minutes: 15 };
const eta = { total_minutes: 27, prep_minutes: 15, travel_minutes: 12, distance_km: 4, restaurant_id: "r1" };
const cart = (restaurant: { is_open: boolean; can_order: boolean }): CartView =>
  ({
    restaurant: { restaurant_id: "r1", name: "Dosa Hub", ...restaurant },
    items: [line],
    item_count: 2,
    total_inr: 240,
    eta,
    within_budget: true,
    high_value: false,
    reconfirmation_needed_for: [],
    constraints: {},
    version: 1,
    notes: [],
  }) as unknown as CartView;
const noop = () => undefined;
const panel = (c?: CartView, problem?: string) => renderToStaticMarkup(<CartPanelView cart={c} problem={problem} onChange={noop} onClear={noop} onRefresh={noop} />);

describe("cart panel and preview card (M2 U2, U3)", () => {
  it("the cart says a closed restaurant is closed, hides the ETA, and shows the API's ETA when it can order", () => {
    const html = panel(cart({ is_open: false, can_order: false }));
    expect(html).toContain("Closed now");
    expect(html).not.toContain("~27 min");
    expect(panel(cart({ is_open: true, can_order: true }))).toContain("~27 min");
    expect(panel(cart({ is_open: true, can_order: false }))).toContain("Does not deliver to you");
    expect(panel(cart({ is_open: true, can_order: true }))).not.toContain("Closed now");
  });

  it("a failed cart change shows an alert that says what to do, and none shows otherwise", () => {
    expect(panel(cart({ is_open: true, can_order: true }), "Check your connection and try again.")).toContain('role="alert"');
    expect(panel(cart({ is_open: true, can_order: true }))).not.toContain('role="alert"');
  });

  it("loading and empty cart are shown on purpose, and every cart control has a focus ring", () => {
    expect(panel(undefined)).toContain('role="status"');
    expect(panel({ ...cart({ is_open: true, can_order: true }), items: [] })).toContain("Your cart is empty");
    const html = panel(cart({ is_open: true, can_order: true }));
    expect(html.match(/<button/g)?.length).toBe(html.match(/focus-visible:outline-2/g)?.length);
  });

  it("preview card: the Arrives in and Deliver to labels stay on one line on a phone", () => {
    const preview = { confirmation_id: "c1", expires_at: "x", expires_in_seconds: 300, restaurant: { restaurant_id: "r1", name: "Dosa Hub" }, items: [line], total_inr: 240, eta, deliver_to: { label: "Home", city: "bengaluru" }, requires_reconfirmation: false, reconfirmation_reasons: [], warnings: [], message_for_user: "", next_step: "" } as unknown as Preview;
    const html = renderToStaticMarkup(<PreviewCard preview={preview} active onConfirm={noop} onEdit={noop} />);
    for (const label of ["Arrives in", "Deliver to"]) expect(html).toMatch(new RegExp(`<span class="[^"]*whitespace-nowrap[^"]*">${label}</span>`));
  });

  it("the preview card shows the API's total minutes and no internal dish ids", () => {
    const preview = { confirmation_id: "c1", expires_at: "x", expires_in_seconds: 300, restaurant: { restaurant_id: "r1", name: "Dosa Hub" }, items: [line], total_inr: 240, eta, deliver_to: { label: "Home", city: "bengaluru" }, requires_reconfirmation: false, reconfirmation_reasons: [], warnings: [], message_for_user: "", next_step: "" } as unknown as Preview;
    const html = renderToStaticMarkup(<PreviewCard preview={preview} active onConfirm={noop} onEdit={noop} />);
    expect(html).toContain("~27 min");
    expect(html).not.toContain(">d1<");
    expect(html).toContain("Yes, place order");
  });

  it("a preview the cart has moved past shows no buttons and says to ask for a new one", () => {
    const preview = { confirmation_id: "c1", expires_at: "x", expires_in_seconds: 300, restaurant: { restaurant_id: "r1", name: "Dosa Hub" }, items: [line], total_inr: 240, eta, deliver_to: { label: "Home", city: "bengaluru" }, requires_reconfirmation: false, reconfirmation_reasons: [], warnings: [], message_for_user: "", next_step: "" } as unknown as Preview;
    const html = renderToStaticMarkup(<PreviewCard preview={preview} active stale onConfirm={noop} onEdit={noop} />);
    expect(html).not.toContain("Yes, place order");
    expect(html).not.toContain("Change something");
    expect(html).toContain("Your cart changed. Ask Genie for a new summary.");
    expect(html).not.toContain('role="status"');
  });
});
