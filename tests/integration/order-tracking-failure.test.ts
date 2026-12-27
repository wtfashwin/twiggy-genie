import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { CITIES } from "@/core/constants";
import { getConfig, resetConfig } from "@/server/config";
import { addToCart } from "@/server/services/cart";
import { getCatalogue } from "@/server/services/catalogue";
import { placeOrder, previewOrder } from "@/server/services/checkout";
import * as orders from "@/server/services/orders";
import { verifyApiToken } from "@/server/services/tokens";

import { mintToken, setupDb } from "./helpers";

const [homeCity] = CITIES;

beforeAll(async () => {
  await setupDb();
});

afterEach(() => {
  delete process.env.SIM_SECONDS_PER_MINUTE;
  delete process.env.TRACKING_RECHECK_SECONDS;
  resetConfig();
  vi.restoreAllMocks();
});

/** A user with one placed order. */
async function placedOrder() {
  const token = await mintToken({ diet: "nonveg", city: homeCity });
  const { userId } = (await verifyApiToken(token))!;
  const cat = await getCatalogue();
  const dish = [...cat.dishes.values()].find((d) => cat.restaurants.get(d.restaurantId)!.city === homeCity && cat.restaurants.get(d.restaurantId)!.isOpen)!;
  await addToCart(userId, { dishId: dish.id, quantity: 1 });
  const { confirmation_id } = await previewOrder(userId);
  const { order_id } = await placeOrder(userId, { confirmationId: confirmation_id });
  return { token, orderId: order_id };
}

async function placedFastOrder() {
  process.env.SIM_SECONDS_PER_MINUTE = "0.02"; // delivery comes within a second or two of real time
  resetConfig();
  return placedOrder();
}

async function readAll(response: Response): Promise<string> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return text;
    text += decoder.decode(value);
  }
}

/** Opens the stream, then makes every later read of the order fail, as a database outage would. */
async function streamWithFailingReads(abortWhenFailing: boolean): Promise<{ text: string; logged: unknown[][] }> {
  const { token, orderId } = await placedFastOrder();
  const real = orders.findOrder;
  let calls = 0;
  const controller = new AbortController();
  vi.spyOn(orders, "findOrder").mockImplementation(async (...args) => {
    if (++calls === 1) return real(...args);
    if (abortWhenFailing) controller.abort();
    throw new Error("database is down");
  });
  const logged: unknown[][] = [];
  vi.spyOn(console, "error").mockImplementation((...args) => void logged.push(args));
  const { GET } = await import("@/app/api/orders/[id]/events/route");
  const response = await GET(
    new Request(`http://twiggy.test/api/orders/${orderId}/events`, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal }),
    { params: Promise.resolve({ id: orderId }) },
  );
  return { text: await readAll(response), logged };
}

describe("order tracking stream when a read fails", () => {
  it("tells the browser to reconnect and logs the cause", async () => {
    const { text, logged } = await streamWithFailingReads(false);
    expect(text).toMatch(/event: error\ndata: {"message":"[^"]+"}/);
    expect(logged.some((args) => args.some((a) => a instanceof Error && a.message === "database is down"))).toBe(true);
  });

  it("stays quiet when the client has already gone away", async () => {
    const { text, logged } = await streamWithFailingReads(true);
    expect(text).not.toContain("event: error");
    expect(logged).toEqual([]);
  });
});

describe("order tracking stream while nothing changes", () => {
  it("sends the status once, however many times it re-checks the order", async () => {
    process.env.SIM_SECONDS_PER_MINUTE = "60"; // real time: the status will not change within a few seconds
    process.env.TRACKING_RECHECK_SECONDS = "1";
    resetConfig();
    const { token, orderId } = await placedOrder();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const controller = new AbortController();
      const { GET } = await import("@/app/api/orders/[id]/events/route");
      const response = await GET(
        new Request(`http://twiggy.test/api/orders/${orderId}/events`, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal }),
        { params: Promise.resolve({ id: orderId }) },
      );
      const reading = readAll(response);
      const ticks = 3;
      for (let i = 0; i < ticks; i++) await vi.advanceTimersByTimeAsync(getConfig().tracking.recheckMs + 50);
      controller.abort();
      await vi.advanceTimersByTimeAsync(getConfig().tracking.recheckMs + 50);
      const text = await reading;
      expect(text.match(/event: status/g) ?? []).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      delete process.env.TRACKING_RECHECK_SECONDS;
    }
  });
});
