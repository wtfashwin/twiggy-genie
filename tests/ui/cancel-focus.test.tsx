import { beforeEach, describe, expect, it, vi } from "vitest";

// No DOM here, so a tiny hook runner stands in for React: slots in call order, effects run at once.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], at: 0 }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: <T,>(init: T) => {
    const k = hooks.at++;
    if (!(k in hooks.slots)) hooks.slots[k] = init;
    return [hooks.slots[k] as T, (v: T) => void (hooks.slots[k] = v)];
  },
  useRef: <T,>(init: T) => {
    const k = hooks.at++;
    if (!(k in hooks.slots)) hooks.slots[k] = { current: init };
    return hooks.slots[k];
  },
  useEffect: () => undefined,
}));
const request = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/components/api", () => ({ api: request, ApiError: class extends Error {} }));

import { OrderTracker } from "@/components/chat/order-tracker";

describe("focus after cancel", () => {
  beforeEach(() => {
    hooks.slots = [];
    hooks.at = 0;
  });

  it("moves focus to the status line once the cancel finishes", async () => {
    const focus = vi.fn();
    vi.stubGlobal("requestAnimationFrame", (fn: () => void) => fn());
    // Slots in call order: view, stream problem, cancelling, confirming, note, status ref.
    hooks.slots[0] = { order_id: "o", status: "PLACED", timeline: [], items: [], restaurant: { restaurant_id: "r", name: "X" } };
    hooks.slots[5] = { current: { focus } };
    const card = OrderTracker({ orderId: "o" }) as unknown as { props: { onCancel: () => Promise<void> } };
    await card.props.onCancel();
    expect(focus).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
