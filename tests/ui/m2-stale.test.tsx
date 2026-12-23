import { type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// No DOM: a tiny hook runner. Effects run once per render when `runEffects` is on.
const h = vi.hoisted(() => ({ slots: [] as unknown[], at: 0, effects: [] as (() => void)[], api: vi.fn(), me: { me: { account: { name: "A" } }, failed: false, reload: () => undefined } }));
vi.mock("react", async (orig) => ({
  ...(await orig<typeof import("react")>()),
  useState: <T,>(init: T) => {
    const k = h.at++;
    if (!(k in h.slots)) h.slots[k] = init;
    return [h.slots[k] as T, (v: T | ((p: T) => T)) => void (h.slots[k] = typeof v === "function" ? (v as (p: T) => T)(h.slots[k] as T) : v)];
  },
  useEffect: (fn: () => void) => void h.effects.push(fn),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ replace: () => undefined }) }));
vi.mock("@/components/api", () => ({ api: h.api }));
vi.mock("@/components/use-me", () => ({ useMe: () => h.me }));
vi.mock("@/components/nav", () => ({ Nav: () => null }));

import OrdersPage from "@/app/orders/page";
import { CartPanel } from "@/components/chat/cart-panel";

const render = <P,>(C: (p: P) => unknown, p: P) => {
  h.at = 0;
  h.effects = [];
  return C(p) as ReactElement<Record<string, unknown>>;
};
const find = (n: unknown, pred: (p: Record<string, unknown>) => boolean): boolean => {
  if (Array.isArray(n)) return n.some((c) => find(c, pred));
  if (!n || typeof n !== "object" || !("props" in n)) return false;
  const p = (n as ReactElement<Record<string, unknown>>).props;
  return pred(p) || find(p.children, pred);
};
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  h.slots = [];
  h.api.mockReset();
});

describe("stale messages go away", () => {
  it("orders: a failed load shows an alert, and a successful retry removes it", async () => {
    h.api.mockRejectedValueOnce(new Error("x"));
    render(OrdersPage, {});
    h.effects.forEach((e) => e());
    await flush();
    expect(find(render(OrdersPage, {}), (p) => p.role === "alert")).toBe(true);
    h.api.mockResolvedValueOnce({ orders: [] });
    h.slots[h.slots.findIndex((s) => s === 0)] = 1; // attempt counter
    render(OrdersPage, {}).props;
    h.effects.forEach((e) => e());
    await flush();
    expect(find(render(OrdersPage, {}), (p) => p.role === "alert")).toBe(false);
  });

  it("cart: a failed change shows a problem, the next success clears it", async () => {
    h.api.mockResolvedValue({ items: [], notes: [], constraints: {} });
    const get = () => render(CartPanel, { refreshKey: "k" }).props as { problem?: string; onChange: (d: string, q: number) => Promise<void> };
    h.api.mockRejectedValueOnce(new Error("Try again."));
    await get().onChange("d1", 1);
    expect(get().problem).toBe("Try again.");
    await get().onChange("d1", 1);
    expect(get().problem).toBeUndefined();
  });

  it("orders: a cancelled card shows the refund", async () => {
    const order = { order_id: "o1", status: "CANCELLED", refund_inr: 124, total_inr: 124, placed_at: "2026-12-23T10:00:00.000Z", restaurant: { name: "Dosa Hub" }, items: [] };
    h.api.mockResolvedValueOnce({ orders: [order] });
    render(OrdersPage, {});
    h.effects.forEach((e) => e());
    await flush();
    expect(JSON.stringify(render(OrdersPage, {}))).toContain("Refund");
  });
});
