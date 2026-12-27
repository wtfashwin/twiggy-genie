// @vitest-environment happy-dom
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: request }));

import { OrderTracker } from "@/components/chat/order-tracker";

import { order } from "./support/fixtures";
import { FakeEventSource } from "./support/network";

describe("focus after cancel", () => {
  beforeEach(() => {
    FakeEventSource.all = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    // The next frame comes at once, so the test needs no timer.
    vi.stubGlobal("requestAnimationFrame", (fn: () => void) => fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    request.mockReset();
  });

  it("moves focus to the status line once the cancel finishes", async () => {
    const user = userEvent.setup();
    const placed = order();
    request.mockImplementation(async (path: string) => (path.endsWith("/cancel") ? {} : order({ status: "CANCELLED", can_cancel: false, refund_inr: placed.total_inr })));
    render(<OrderTracker orderId={placed.order_id} />);
    act(() => FakeEventSource.all[0]!.emit("status", new MessageEvent("status", { data: JSON.stringify(placed) })));
    await user.click(screen.getByRole("button", { name: /^cancel/i }));
    await user.click(screen.getByRole("button", { name: /yes, cancel/i }));
    const status = document.querySelector<HTMLElement>("span[tabindex='-1']")!;
    expect(status.textContent).toMatch(/cancelled/i);
    expect(document.activeElement).toBe(status);
  });
});
