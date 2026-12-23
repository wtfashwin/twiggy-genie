import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type { Schedule } from "@/core/simulator";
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
async function placed(quickKitchen = false): Promise<{ token: string; userId: string; orderId: string; schedule: Schedule }> {
  const token = await mintToken({ diet: "nonveg", city: "Pune" });
  const { userId } = (await verifyApiToken(token))!;
  const cat = await getCatalogue();
  const open = [...cat.dishes.values()].filter((d) => cat.restaurants.get(d.restaurantId)!.city === "Pune" && cat.restaurants.get(d.restaurantId)!.isOpen);
  // quickKitchen: the shortest prep, so the OUT_FOR_DELIVERY phase is long compared with the time to reach it.
  const dish = quickKitchen ? open.reduce((a, b) => (b.prepMinutes < a.prepMinutes ? b : a)) : open[0]!;
  if (quickKitchen) {
    process.env.SIM_SECONDS_PER_MINUTE = String(3 / Math.max(dish.prepMinutes, 3)); // OUT_FOR_DELIVERY lands at 3 real seconds
    resetConfig();
  }
  await addToCart(userId, { dishId: dish.id, quantity: 1 });
  const { confirmation_id } = await previewOrder(userId);
  const { order_id } = await placeOrder(userId, { confirmationId: confirmation_id });
  return { token, userId, orderId: order_id, schedule: (await findOrder(userId, order_id)).schedule };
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

  it("SSE re-reads on a tick while the order is OUT_FOR_DELIVERY, not only before DELIVERED", async () => {
    // Timeline (real seconds): recheck 2 s, OUT_FOR_DELIVERY at 3 s. The last tick before it reads at about 2.1 s.
    // The cancel lands at 2.5 s, after that read and before OUT_FOR_DELIVERY, so only a tick in the OFD phase can find it.
    // With the old `can_cancel &&` guard that tick never happens and CANCELLED arrives only at the final read at DELIVERED.
    process.env.TRACKING_RECHECK_SECONDS = "2";
    const { token, userId, orderId, schedule } = await placed(true);
    const outAt = new Date(schedule.outForDeliveryAt).getTime();
    const deliveredAt = new Date(schedule.deliveredAt).getTime();
    expect(deliveredAt - outAt).toBeGreaterThan(3_000); // room for a tick at OFD + 2 s and a 0.5 s margin before DELIVERED
    const timer = setTimeout(() => void cancelOrder(userId, { orderId }), outAt - 500 - Date.now());
    let endedAt = 0;
    const text = await readEvents(token, orderId, async (status) => {
      if (status === "CANCELLED") endedAt = Date.now();
    });
    clearTimeout(timer);
    expect(text).toMatch(/event: end\ndata: {"status":"CANCELLED"}/);
    expect(endedAt).toBeLessThan(deliveredAt - 500);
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
