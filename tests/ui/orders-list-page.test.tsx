import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (orig) => (await import("./support/mini-dom")).withHooks(await orig<typeof import("react")>()));
vi.mock("next/link", async () => (await import("./support/mini-dom")).linkMock);
const nav = vi.hoisted(() => {
  const replace = vi.fn();
  return { replace, router: { replace } };
});
vi.mock("next/navigation", () => ({ useRouter: () => nav.router, usePathname: () => "/orders" }));
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));
vi.mock("@/components/chat/order-tracker", () => ({ OrderTracker: (p: { orderId: string }) => ({ type: "section", props: { "data-tracker": p.orderId } }) }));

import OrdersPage from "@/app/orders/page";
import { api } from "@/components/api";
import { inr } from "@/components/ui";
import { LIFECYCLE } from "@/core/simulator";

import { fakeApi, type Handler } from "./support/fake-api";
import { me, order } from "./support/fixtures";
import { by, mount } from "./support/mini-dom";

const DONE = LIFECYCLE[LIFECYCLE.length - 1]!;
const ACTIVE = LIFECYCLE.slice(0, -1);

function serve(orders: Handler, account: Handler = () => me()) {
  vi.mocked(api).mockImplementation(fakeApi({ "GET /api/me": account, "GET /api/orders": orders }) as never);
}
beforeEach(() => {
  vi.mocked(api).mockReset();
  vi.stubGlobal("window", { location: { pathname: "/orders", search: "", hash: "" } });
});

describe("orders page", () => {
  it("says it is loading until the list arrives", async () => {
    serve(() => new Promise(() => undefined));
    const app = mount(<OrdersPage />);
    await app.settle();
    expect(app.text(app.get(by.role("status"))).length).toBeGreaterThan(0);
  });

  it("with no orders tells the person how one appears", async () => {
    serve(() => ({ orders: [] }));
    const app = mount(<OrdersPage />);
    await app.settle();
    expect(app.query(by.role("status"))).toBeUndefined();
    expect(app.all(by.type("p")).some((p) => app.text(p).length > 0)).toBe(true);
  });

  it("shows a live tracker for every order that is still moving", async () => {
    const orders = ACTIVE.map((status, i) => order({ status, order_id: `ord_live${i}` }));
    serve(() => ({ orders }));
    const app = mount(<OrdersPage />);
    await app.settle();
    const trackers = app.all((n) => "data-tracker" in n.props).map((n) => n.props["data-tracker"]);
    expect(trackers).toEqual(orders.map((o) => o.order_id));
  });

  it("shows a delivered order as a finished card with its total", async () => {
    const delivered = order({ status: DONE, total_inr: 12345 });
    serve(() => ({ orders: [delivered] }));
    const app = mount(<OrdersPage />);
    await app.settle();
    const text = app.text();
    expect(text).toContain(delivered.restaurant.name);
    expect(text).toContain(inr(delivered.total_inr));
    for (const i of delivered.items) expect(text).toContain(`${i.qty}× ${i.name}`);
    expect(text).toContain(new Date(delivered.placed_at).toLocaleString("en-IN"));
    expect(text).not.toMatch(/refund/i);
    expect(app.all((n) => "data-tracker" in n.props)).toHaveLength(0);
  });

  it("shows a cancelled order with its refund, and zero when none is recorded", async () => {
    const refunded = order({ status: "CANCELLED", refund_inr: 321, order_id: "ord_c1" });
    const none = order({ status: "CANCELLED", refund_inr: undefined, order_id: "ord_c2" });
    serve(() => ({ orders: [refunded, none] }));
    const app = mount(<OrdersPage />);
    await app.settle();
    const text = app.text();
    expect(text).toContain(inr(321));
    expect(text).toContain(inr(0));
    expect(text.match(/Refund/g)).toHaveLength(2);
  });

  it("tells a delivered order apart from a cancelled one by its badge", async () => {
    serve(() => ({ orders: [order({ status: DONE, order_id: "a" }), order({ status: "CANCELLED", order_id: "b" })] }));
    const app = mount(<OrdersPage />);
    await app.settle();
    const badges = app.all((n) => n.type === "span" && String(n.props.className).includes("ring-1"));
    expect(badges).toHaveLength(2);
    expect(app.text(badges[0]!)).not.toBe(app.text(badges[1]!));
    expect(badges[0]!.props.className).not.toBe(badges[1]!.props.className);
  });

  it("when the list fails, shows an alert that takes focus; trying again loads it", async () => {
    let calls = 0;
    const orders = [order({ status: DONE })];
    serve(() => {
      if (calls++ === 0) throw new Error("offline");
      return { orders };
    });
    const app = mount(<OrdersPage />);
    await app.settle();
    const alert = app.get(by.role("alert"));
    expect(app.isFocused(alert)).toBe(true);
    await app.fire(app.get(by.type("button", { type: "button" })), "onClick");
    expect(app.query(by.role("alert"))).toBeUndefined();
    expect(app.text()).toContain(orders[0]!.restaurant.name);
  });

  it("when the account cannot be loaded, offers to retry that instead", async () => {
    let calls = 0;
    serve(() => ({ orders: [] }), () => {
      if (calls++ === 0) throw new Error("offline");
      return me();
    });
    const app = mount(<OrdersPage />);
    await app.settle();
    await app.fire(app.get(by.type("button", { type: "button" })), "onClick");
    expect(calls).toBe(2);
  });

  it("an answer that arrives after leaving the page is ignored", async () => {
    let finish!: (v: unknown) => void;
    serve(() => new Promise((res) => (finish = res)));
    const app = mount(<OrdersPage />);
    await app.settle();
    app.unmount();
    const before = app.renders;
    finish({ orders: [order()] });
    await app.settle();
    expect(app.renders).toBe(before);
  });

  it("a failure that arrives after leaving the page is ignored too", async () => {
    let fail!: (e: unknown) => void;
    serve(() => new Promise((_, rej) => (fail = rej)));
    const app = mount(<OrdersPage />);
    await app.settle();
    app.unmount();
    const before = app.renders;
    fail(new Error("late"));
    await app.settle();
    expect(app.renders).toBe(before);
  });
});
