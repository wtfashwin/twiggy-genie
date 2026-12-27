// @vitest-environment happy-dom
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => {
  const router = { replace: () => undefined };
  return { useRouter: () => router, usePathname: () => "/orders" };
});
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));
vi.mock("@/components/chat/order-tracker", () => ({ OrderTracker: (p: { orderId: string }) => <section data-tracker={p.orderId} /> }));

import OrdersPage from "@/app/orders/page";
import { api } from "@/components/api";
import { inr } from "@/components/ui";
import { LIFECYCLE } from "@/core/simulator";

import { fakeApi, type Handler } from "./support/fake-api";
import { me, order } from "./support/fixtures";

const DONE = LIFECYCLE[LIFECYCLE.length - 1]!;
const ACTIVE = LIFECYCLE.slice(0, -1);

function serve(orders: Handler, account: Handler = () => me()) {
  vi.mocked(api).mockImplementation(fakeApi({ "GET /api/me": account, "GET /api/orders": orders }) as never);
}
beforeEach(() => {
  vi.mocked(api).mockReset();
});

const settle = () => act(async () => {});
const mountPage = async () => {
  const view = render(<OrdersPage />);
  await settle();
  return view;
};
const trackers = () => Array.from(document.querySelectorAll("[data-tracker]")).map((n) => n.getAttribute("data-tracker"));
const retry = () => screen.getByRole("button", { name: /try again/i });

describe("orders page", () => {
  it("says it is loading until the list arrives", async () => {
    serve(() => new Promise(() => undefined));
    await mountPage();
    expect(screen.getByRole("status").textContent!.length).toBeGreaterThan(0);
  });

  it("with no orders tells the person how one appears", async () => {
    serve(() => ({ orders: [] }));
    await mountPage();
    expect(screen.queryByRole("status")).toBeNull();
    expect(Array.from(document.querySelectorAll("p")).some((p) => (p.textContent ?? "").length > 0)).toBe(true);
  });

  it("shows a live tracker for every order that is still moving", async () => {
    const orders = ACTIVE.map((status, i) => order({ status, order_id: `ord_live${i}` }));
    serve(() => ({ orders }));
    await mountPage();
    expect(trackers()).toEqual(orders.map((o) => o.order_id));
  });

  it("shows a delivered order as a finished card with its total", async () => {
    const delivered = order({ status: DONE, total_inr: 12345 });
    serve(() => ({ orders: [delivered] }));
    await mountPage();
    const text = document.body.textContent!;
    expect(text).toContain(delivered.restaurant.name);
    expect(text).toContain(inr(delivered.total_inr));
    for (const i of delivered.items) expect(text).toContain(`${i.qty}× ${i.name}`);
    expect(text).toContain(new Date(delivered.placed_at).toLocaleString("en-IN"));
    expect(text).not.toMatch(/refund/i);
    expect(trackers()).toHaveLength(0);
  });

  it("shows a cancelled order with its refund, and zero when none is recorded", async () => {
    const refunded = order({ status: "CANCELLED", refund_inr: 321, order_id: "ord_c1" });
    const none = order({ status: "CANCELLED", refund_inr: undefined, order_id: "ord_c2" });
    serve(() => ({ orders: [refunded, none] }));
    await mountPage();
    const text = document.body.textContent!;
    expect(text).toContain(inr(321));
    expect(text).toContain(inr(0));
    expect(text.match(/Refund/g)).toHaveLength(2);
  });

  it("tells a delivered order apart from a cancelled one by its badge", async () => {
    serve(() => ({ orders: [order({ status: DONE, order_id: "a" }), order({ status: "CANCELLED", order_id: "b" })] }));
    await mountPage();
    const badges = Array.from(document.querySelectorAll("span")).filter((n) => n.className.includes("ring-1"));
    expect(badges).toHaveLength(2);
    expect(badges[0]!.textContent).not.toBe(badges[1]!.textContent);
    expect(badges[0]!.className).not.toBe(badges[1]!.className);
  });

  it("when the list fails, shows an alert that takes focus; trying again loads it", async () => {
    let calls = 0;
    const orders = [order({ status: DONE })];
    serve(() => {
      if (calls++ === 0) throw new Error("offline");
      return { orders };
    });
    await mountPage();
    const alert = (await screen.findByRole("alert"));
    expect(document.activeElement).toBe(alert);
    await userEvent.setup().click(retry());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.body.textContent).toContain(orders[0]!.restaurant.name);
  });

  it("when the account cannot be loaded, offers to retry that instead", async () => {
    let calls = 0;
    serve(() => ({ orders: [] }), () => {
      if (calls++ === 0) throw new Error("offline");
      return me();
    });
    await mountPage();
    await userEvent.setup().click(retry());
    expect(calls).toBe(2);
  });

  it("an answer that arrives after leaving the page is ignored", async () => {
    let finish!: (v: unknown) => void;
    serve(() => new Promise((res) => (finish = res)));
    const view = await mountPage();
    view.unmount();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await act(async () => finish({ orders: [order()] }));
    expect(error).not.toHaveBeenCalled();
    expect(document.body.textContent).toBe("");
    error.mockRestore();
  });

  it("a failure that arrives after leaving the page is ignored too", async () => {
    let fail!: (e: unknown) => void;
    serve(() => new Promise((_, rej) => (fail = rej)));
    const view = await mountPage();
    view.unmount();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await act(async () => fail(new Error("late")));
    expect(error).not.toHaveBeenCalled();
    expect(document.body.textContent).toBe("");
    error.mockRestore();
  });
});
