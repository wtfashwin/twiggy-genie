import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { resetConfig } from "@/server/config";
import { addToCart } from "@/server/services/cart";
import { getCatalogue } from "@/server/services/catalogue";
import { placeOrder, previewOrder } from "@/server/services/checkout";
import { cancelOrder, findOrder, orderView } from "@/server/services/orders";
import { verifyApiToken } from "@/server/services/tokens";

import { mintToken, setupDb } from "./helpers";

beforeAll(async () => {
  await setupDb();
});

afterEach(() => {
  for (const k of ["SIM_SECONDS_PER_MINUTE", "TRACKING_RECHECK_SECONDS"]) delete process.env[k];
  resetConfig();
});

/** A fresh Pune test user with one placed order. */
async function placed(): Promise<{ token: string; userId: string; orderId: string }> {
  const token = await mintToken({ diet: "nonveg", city: "Pune" });
  const { userId } = (await verifyApiToken(token))!;
  const cat = await getCatalogue();
  const dish = [...cat.dishes.values()].find((d) => cat.restaurants.get(d.restaurantId)!.city === "Pune" && cat.restaurants.get(d.restaurantId)!.isOpen)!;
  await addToCart(userId, { dishId: dish.id, quantity: 1 });
  const { confirmation_id } = await previewOrder(userId);
  const { order_id } = await placeOrder(userId, { confirmationId: confirmation_id });
  return { token, userId, orderId: order_id };
}

/** Reads the stream until `end`, calling `onStatus` for each status event seen (once per status). */
async function readEvents(token: string, orderId: string, onStatus: (status: string) => Promise<unknown>): Promise<string> {
  const { GET } = await import("@/app/api/orders/[id]/events/route");
  const res = await GET(new Request(`http://twiggy.test/api/orders/${orderId}/events`, { headers: { authorization: `Bearer ${token}` } }), {
    params: Promise.resolve({ id: orderId }),
  });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const seen = new Set<string>();
  const deadline = Date.now() + 15_000;
  while (!text.includes("event: end") && Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
    for (const m of text.matchAll(/"status":"([A-Z_]+)"/g)) {
      if (!seen.has(m[1]!)) {
        seen.add(m[1]!);
        await onStatus(m[1]!);
      }
    }
  }
  await reader.cancel();
  return text;
}

describe("SSE and track_order agree", () => {
  it("SSE agrees with track_order after a cancel made near OUT_FOR_DELIVERY", async () => {
    process.env.SIM_SECONDS_PER_MINUTE = "0.2";
    process.env.TRACKING_RECHECK_SECONDS = "1";
    resetConfig();
    const { token, userId, orderId } = await placed();
    let cancelled = false;
    const text = await readEvents(token, orderId, async (status) => {
      if (status === "PREPARING" && !cancelled) {
        cancelled = true;
        await cancelOrder(userId, { orderId });
      }
    });
    const final = orderView(await findOrder(userId, orderId), new Date());
    expect(final.status).toBe("CANCELLED");
    expect(text).toMatch(/event: end\ndata: {"status":"CANCELLED"}/);
    expect(text).not.toContain('"status":"DELIVERED"');
  });

  it("SSE re-reads the order before it sends DELIVERED", async () => {
    process.env.SIM_SECONDS_PER_MINUTE = "0.05";
    process.env.TRACKING_RECHECK_SECONDS = "60"; // no tick happens, so only the final read can see the cancel
    resetConfig();
    const { token, userId, orderId } = await placed();
    let cancelled = false;
    const text = await readEvents(token, orderId, async () => {
      if (!cancelled) {
        cancelled = true;
        await cancelOrder(userId, { orderId });
      }
    });
    expect(text).toMatch(/event: end\ndata: {"status":"CANCELLED"}/);
    expect(text).not.toContain('"status":"DELIVERED"');
  });
});
