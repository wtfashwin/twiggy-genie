import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { eq } from "drizzle-orm";
import { getConfig, resetConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { apiTokens } from "@/server/db/schema";
import { addToCart } from "@/server/services/cart";
import { getCatalogue } from "@/server/services/catalogue";
import { placeOrder, previewOrder } from "@/server/services/checkout";
import { cancelOrder, findOrder, orderView } from "@/server/services/orders";
import { issueApiToken, verifyApiToken } from "@/server/services/tokens";

import { mintToken, setupDb } from "./helpers";

beforeAll(async () => {
  await setupDb();
});

afterEach(() => {
  vi.useRealTimers();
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

/** Reads the event stream until `end` (or the timeout), calling `onFirst` once the first event arrives. */
async function readEvents(token: string, orderId: string, onFirst?: () => Promise<unknown>): Promise<string> {
  const { GET } = await import("@/app/api/orders/[id]/events/route");
  const res = await GET(new Request(`http://twiggy.test/api/orders/${orderId}/events`, { headers: { authorization: `Bearer ${token}` } }), {
    params: Promise.resolve({ id: orderId }),
  });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let first = true;
  const deadline = Date.now() + 8_000;
  while (!text.includes("event: end") && Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
    if (first && text.includes("event: status")) {
      first = false;
      await onFirst?.();
    }
  }
  await reader.cancel();
  return text;
}

describe("live order tracking (SSE)", () => {
  it("streams every status to DELIVERED, then ends", async () => {
    process.env.SIM_SECONDS_PER_MINUTE = "0.01"; // a whole delivery in well under a second
    resetConfig();
    const { token, orderId } = await placed();
    const text = await readEvents(token, orderId);
    for (const status of ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]) expect(text).toContain(`"status":"${status}"`);
    expect(text).toMatch(/event: end\ndata: {"status":"DELIVERED"}/);
  });

  it("delivers exactly at the quoted ETA with every state a minute apart or more", async () => {
    const { userId, orderId } = await placed();
    const order = await findOrder(userId, orderId);
    const { schedule } = order;
    const minute = schedule.secondsPerSimMinute * 1000;
    const times = [schedule.placedAt, schedule.acceptedAt, schedule.preparingAt, schedule.outForDeliveryAt, schedule.deliveredAt].map((t) => Date.parse(t));
    expect(times[4]! - times[0]!).toBe(order.etaMinutes * minute);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(minute);
    expect(orderView(order, new Date(times[4]!)).timeline.map((t) => t.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
  });

  it("notices a cancellation made elsewhere within the re-check interval", async () => {
    process.env.TRACKING_RECHECK_SECONDS = "1";
    resetConfig();
    const { token, userId, orderId } = await placed();
    const text = await readEvents(token, orderId, () => cancelOrder(userId, { orderId }));
    expect(text).toMatch(/event: end\ndata: {"status":"CANCELLED"}/);
  });
});

describe("token cache", () => {
  it("never outlives the token's own expiry", async () => {
    const { userId } = (await verifyApiToken(await mintToken({ diet: "veg", city: "Pune" })))!;
    const { token } = await issueApiToken(await getDb(), userId, "short-lived", 30_000);
    expect(await verifyApiToken(token)).toBeDefined(); // now cached
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 31_000);
    expect(await verifyApiToken(token)).toBeUndefined();
  });

  it("keeps a revoked token working for the cache time, then refuses it", async () => {
    const { userId } = (await verifyApiToken(await mintToken({ diet: "veg", city: "Pune" })))!;
    const { id, token } = await issueApiToken(await getDb(), userId, "to revoke");
    expect(await verifyApiToken(token)).toBeDefined(); // now cached
    // Another instance revokes it: this instance's cache is not told.
    await (await getDb()).update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.id, id));
    const ttlMs = getConfig().tokenCache.ttlMs;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + ttlMs - 1_000);
    expect(await verifyApiToken(token)).toBeDefined();
    vi.setSystemTime(Date.now() + 2_000);
    expect(await verifyApiToken(token)).toBeUndefined();
  });
});
