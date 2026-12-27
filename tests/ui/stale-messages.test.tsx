// @vitest-environment happy-dom
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ api: vi.fn(), me: { me: { account: { name: "A" } }, failed: false, reload: () => undefined } }));
vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ replace: () => undefined }) }));
vi.mock("@/components/api", () => ({ api: h.api }));
vi.mock("@/components/use-me", () => ({ useMe: () => h.me }));
vi.mock("@/components/nav", () => ({ Nav: () => null }));

import OrdersPage from "@/app/orders/page";
import { CartPanel } from "@/components/chat/cart-panel";
import { inr } from "@/components/ui";
import type { CartView, OrderView } from "@/core/schemas";

import { order } from "./support/fixtures";

const dish = { dish_id: "d1", name: "Masala dosa", qty: 1, price_inr: 90, line_total_inr: 90, veg_type: "veg", spice_level: 1, allergens: [], prep_minutes: 10 };
const cart = { items: [dish], item_count: 1, total_inr: dish.line_total_inr, within_budget: true, high_value: false, reconfirmation_needed_for: [], notes: [], constraints: {}, version: 1 } as unknown as CartView;
const failure = "Try again.";
const typing = () => userEvent.setup({ delay: null });
const more = () => screen.getByRole("button", { name: `One more ${dish.name}` });

beforeEach(() => {
  h.api.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("stale messages go away", () => {
  it("orders: a failed load shows an alert, and a successful retry removes it", async () => {
    const user = typing();
    h.api.mockRejectedValueOnce(new Error("x"));
    render(<OrdersPage />);
    expect((await screen.findByRole("alert")).textContent).toContain("We could not load your orders");
    h.api.mockResolvedValueOnce({ orders: [] });
    await user.click(screen.getByRole("button", { name: /try again/i }));
    await screen.findByText(/no orders yet/i);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("cart: a failed change shows a problem, the next success clears it", async () => {
    const user = typing();
    h.api.mockResolvedValue(cart);
    render(<CartPanel refreshKey="k" />);
    await screen.findByText(dish.name);
    h.api.mockRejectedValueOnce(new Error(failure));
    await user.click(more());
    expect((await screen.findByRole("alert")).textContent).toBe(failure);
    await user.click(more());
    await act(async () => undefined);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("cart: a successful poll clears an old problem, and a successful change tells the page the cart was edited", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const edited = vi.fn();
    h.api.mockResolvedValue(cart);
    render(<CartPanel refreshKey="k" onEdited={edited} />);
    await act(async () => undefined);
    h.api.mockRejectedValueOnce(new Error(failure));
    await act(async () => more().click());
    expect(screen.getByRole("alert").textContent).toBe(failure);
    expect(edited).not.toHaveBeenCalled();
    await act(async () => void (await vi.runOnlyPendingTimersAsync())); // the next poll
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => more().click());
    expect(edited).toHaveBeenCalledTimes(1);
  });

  it("orders: the load error takes focus when it appears", async () => {
    h.api.mockRejectedValueOnce(new Error("x"));
    render(<OrdersPage />);
    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(alert);
  });

  it("orders: a cancelled card shows the refund", async () => {
    const cancelled: OrderView = order({ status: "CANCELLED", can_cancel: false, refund_inr: 124, total_inr: 124 });
    h.api.mockResolvedValueOnce({ orders: [cancelled] });
    render(<OrdersPage />);
    expect((await screen.findByText(/^Refund/)).textContent).toContain(inr(cancelled.refund_inr ?? 0));
  });
});
