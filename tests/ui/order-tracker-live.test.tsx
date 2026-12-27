// @vitest-environment happy-dom
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cancelAndRefresh, OrderTracker } from "@/components/chat/order-tracker";
import { inr } from "@/components/ui";
import type { OrderView } from "@/core/schemas";
import { FakeEventSource, installServer, json, type FakeServer } from "./support/network";

const ORDER = "ord_live";
const orderView = (over: Record<string, unknown> = {}): OrderView =>
  ({
    order_id: ORDER,
    status: "PREPARING",
    timeline: [{ status: "PLACED", at: "2026-12-23T10:00:00.000Z" }],
    eta_minutes: 30,
    expected_delivery_at: "2026-12-23T10:30:00.000Z",
    seconds_per_minute: 60,
    eta_remaining_minutes: 17,
    can_cancel: true,
    refund_if_cancelled_now_inr: 200,
    restaurant: { restaurant_id: "r1", name: "Dosa Hub" },
    items: [],
    total_inr: 300,
    ...over,
  }) as unknown as OrderView;

const flush = (work: () => unknown = () => undefined) => act(async () => void (await work()));
const status = (source: FakeEventSource, view: OrderView) => flush(() => source.emit("status", new MessageEvent("status", { data: JSON.stringify(view) })));
const source = () => FakeEventSource.all.at(-1)!;
const text = () => document.body.textContent ?? "";
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const buttons = (name?: string | RegExp) => screen.queryAllByRole("button", name === undefined ? {} : { name });
const lastButton = () => buttons().at(-1)!;
const runsRaf = () => vi.stubGlobal("requestAnimationFrame", (fn: () => void) => void fn());

let server: FakeServer;
let user: ReturnType<typeof userEvent.setup>;
const click = async (el: HTMLElement) => {
  await user.click(el);
  await flush();
};
beforeEach(() => {
  FakeEventSource.all = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  server = installServer();
  user = userEvent.setup();
});
afterEach(() => vi.unstubAllGlobals());

describe("live order card", () => {
  it("says it is connecting, then shows each status the server pushes, and closes the stream when it ends or is left", async () => {
    render(<OrderTracker orderId={ORDER} />);
    expect(source().url).toContain(ORDER);
    expect(screen.getByRole("status").textContent).toContain(ORDER);
    await status(source(), orderView());
    const first = text();
    expect(first).toContain("Dosa Hub");
    expect(first).toContain(inr(300));
    expect(first).toContain(String(orderView().eta_remaining_minutes));
    await status(source(), orderView({ status: "OUT_FOR_DELIVERY", eta_remaining_minutes: 5 }));
    expect(text()).toContain("5 min");
    await flush(() => source().emit("end", new Event("end")));
    expect(source().closed).toBe(true);
    const other = render(<OrderTracker orderId="another" />);
    const second = source();
    other.unmount();
    expect(second.closed).toBe(true);
  });

  it("shows a server error as an alert before any status, and a good status clears it", async () => {
    render(<OrderTracker orderId={ORDER} />);
    const message = "tracking is down";
    await flush(() => source().emit("error", new MessageEvent("error", { data: JSON.stringify({ message }) })));
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    await status(source(), orderView());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a plain drop is silent while the browser retries, and a closed stream says tracking is unavailable", async () => {
    render(<OrderTracker orderId={ORDER} />);
    await flush(() => source().emit("error", new Event("error")));
    expect(screen.queryByRole("alert")).toBeNull();
    source().readyState = FakeEventSource.CLOSED;
    await flush(() => source().emit("error", new Event("error")));
    expect(screen.queryByRole("alert")).not.toBeNull();
  });

  it("a cancelled order stays cancelled when an older status arrives late", async () => {
    render(<OrderTracker orderId={ORDER} />);
    await status(source(), orderView({ status: "CANCELLED", can_cancel: false, refund_inr: 120 }));
    await status(source(), orderView({ status: "PREPARING" }));
    expect(text()).toContain(inr(120));
  });
});

describe("cancelling from the card", () => {
  it("asks first, lets the user keep the order, then cancels, shows the cancelled card and moves focus to the status line", async () => {
    runsRaf();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.route(`POST /api/orders/${ORDER}/cancel`, async () => {
      await gate;
      return json({});
    });
    server.route(`GET /api/orders/${ORDER}`, () => json(orderView({ status: "CANCELLED", can_cancel: false, refund_inr: 200 })));
    render(<OrderTracker orderId={ORDER} />);
    await status(source(), orderView());
    const view = orderView();
    const ask = button(/^Cancel/);
    expect(ask.textContent).toContain(inr(view.refund_if_cancelled_now_inr)); // a partial refund is named on the button
    await click(ask);
    expect(text()).toContain(inr(view.refund_if_cancelled_now_inr));
    await click(button("Keep order"));
    expect(buttons("Keep order")).toHaveLength(0);
    await click(button(/^Cancel/));
    await click(lastButton());
    expect(buttons().every((b) => (b as HTMLButtonElement).disabled)).toBe(true); // in flight: both buttons off
    await flush(() => release());
    expect(server.callsTo(`POST /api/orders/${ORDER}/cancel`)).toHaveLength(1);
    expect(text()).toContain(inr(200));
    expect(buttons()).toHaveLength(0);
    expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
  });

  it("a full refund is said as the whole amount", async () => {
    render(<OrderTracker orderId={ORDER} />);
    await status(source(), orderView({ refund_if_cancelled_now_inr: 300 }));
    const ask = button(/^Cancel/);
    expect(ask.textContent).not.toContain(inr(300));
    await click(ask);
    expect(text()).toContain(inr(300));
  });

  it("a failed cancel shows the server's reason, until the status moves on", async () => {
    runsRaf();
    const reason = "Too late to cancel";
    server.route(`POST /api/orders/${ORDER}/cancel`, () => json({ error: { message: reason } }, 409));
    render(<OrderTracker orderId={ORDER} />);
    await status(source(), orderView());
    await click(button(/^Cancel/));
    await click(lastButton());
    expect((await screen.findByRole("alert")).textContent).toBe(reason);
    await status(source(), orderView({ status: "OUT_FOR_DELIVERY" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a cancel the server took stays cancelled even when re-reading the order fails", async () => {
    runsRaf();
    server.route(`POST /api/orders/${ORDER}/cancel`, () => json({}));
    server.route(`GET /api/orders/${ORDER}`, () => json({ error: { message: "x" } }, 500));
    render(<OrderTracker orderId={ORDER} />);
    await status(source(), orderView());
    await click(button(/^Cancel/));
    await click(lastButton());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(server.callsTo(`POST /api/orders/${ORDER}/cancel`)).toHaveLength(1);
  });
});

describe("cancelled card and failure wording", () => {
  it("a cancelled order with no refund figure shows a zero refund", async () => {
    render(<OrderTracker orderId={ORDER} />);
    await status(source(), orderView({ status: "CANCELLED", can_cancel: false }));
    expect(text()).toContain(inr(0));
  });

  it("a cancel that fails with something that is not an Error still gives a readable message", async () => {
    const show = vi.fn();
    const failure = await cancelAndRefresh(ORDER, show, (() => Promise.reject("offline")) as never);
    expect(failure).toBe("Could not cancel");
    expect(failure).not.toBe("offline");
    expect(show).not.toHaveBeenCalled();
  });
});
