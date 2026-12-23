import { and, desc, eq } from "drizzle-orm";

import { refundInr } from "@/core/pricing";
import type { CancelResult, OrderView, ProfileView } from "@/core/schemas";
import { deriveStatus } from "@/core/simulator";
import { orderableCard } from "@/core/suggest";
import { getConfig } from "../config";
import { getDb } from "@/server/db/client";
import { orders } from "@/server/db/schema";
import { DomainError } from "@/server/errors";

import { suggestionLimits } from "./browse";
import { getCatalogue } from "./catalogue";
import { fromOrderLine } from "./checkout";
import { deliverTo, loadUserContext } from "./context";
import { isCentreDefault, podView } from "./location";
import { soldOutAmong } from "./stock";

type OrderRow = typeof orders.$inferSelect;

export function orderView(order: OrderRow, now = new Date()): OrderView {
  const derived = deriveStatus(order.schedule, now, order.cancelledAt);
  return {
    order_id: order.id,
    status: derived.status,
    timeline: derived.timeline,
    eta_minutes: order.etaMinutes,
    ...(derived.status === "CANCELLED" ? {} : { expected_delivery_at: order.schedule.deliveredAt }),
    eta_remaining_minutes: derived.etaRemainingMinutes,
    minutes_are_simulated: true,
    seconds_per_minute: getConfig().simSecondsPerMinute,
    can_cancel: derived.canCancel,
    refund_if_cancelled_now_inr: refundInr(order.totalInr, derived.refundShareIfCancelled),
    restaurant: { restaurant_id: order.restaurantId, name: order.restaurantName },
    items: order.items.map(fromOrderLine),
    total_inr: order.totalInr,
    deliver_to: deliverTo(order.address),
    placed_at: order.placedAt.toISOString(),
    ...(order.cancelledAt ? { cancelled_at: order.cancelledAt.toISOString(), refund_inr: order.refundInr ?? 0 } : {}),
  };
}

function notFound(orderId?: string): DomainError {
  return orderId
    ? new DomainError("ORDER_NOT_FOUND", `No order ${orderId} exists for this user.`, { hint: "Call track_order without an order_id to see the latest order." })
    : new DomainError("ORDER_NOT_FOUND", "This user has not placed any orders yet.", {
        hint: "Nothing to track yet. Add dishes with add_to_cart, then preview_order and place_order.",
      });
}

/** This user's order by id, or their latest order. Another user's order is "not found". */
export async function findOrder(userId: string, orderId?: string): Promise<OrderRow> {
  const db = await getDb();
  const id = orderId?.trim();
  const [order] = id
    ? await db.select().from(orders).where(and(eq(orders.id, id), eq(orders.userId, userId)))
    : await db.select().from(orders).where(eq(orders.userId, userId)).orderBy(desc(orders.placedAt)).limit(1);
  if (!order) throw notFound(id);
  return order;
}

export async function trackOrder(userId: string, orderId?: string): Promise<OrderView> {
  return orderView(await findOrder(userId, orderId));
}

export async function listOrders(userId: string, limit = 20): Promise<OrderView[]> {
  const db = await getDb();
  const rows = await db.select().from(orders).where(eq(orders.userId, userId)).orderBy(desc(orders.placedAt)).limit(limit);
  const now = new Date();
  return rows.map((o) => orderView(o, now));
}

export async function cancelOrder(userId: string, input: { orderId: string; reason?: string }): Promise<CancelResult> {
  const db = await getDb();
  const orderId = input.orderId.trim();
  if (!orderId) throw new DomainError("INVALID_INPUT", "Send the id of the order to cancel.", { hint: "Call track_order without an order_id to see the latest order and its id." });
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
      .for("update");
    if (!order) throw notFound(orderId);
    if (order.cancelledAt) {
      throw new DomainError("ALREADY_CANCELLED", `Order ${order.id} is already cancelled.`, {
        hint: "Nothing more to do. Use track_order to see the refund, or place a new order.",
        details: { refund_inr: order.refundInr ?? 0 } });
    }
    const now = new Date();
    const derived = deriveStatus(order.schedule, now);
    if (!derived.canCancel) {
      throw new DomainError("CANNOT_CANCEL", `Order ${order.id} is ${derived.status.replaceAll("_", " ").toLowerCase()} and can no longer be cancelled.`, {
        hint: "Orders can be cancelled until they are out for delivery.",
        details: { status: derived.status },
      });
    }
    const refund = refundInr(order.totalInr, derived.refundShareIfCancelled);
    await tx
      .update(orders)
      .set({ cancelledAt: now, cancelReason: input.reason?.slice(0, 200) ?? null, refundInr: refund })
      .where(eq(orders.id, order.id));
    const percent = Math.round(derived.refundShareIfCancelled * 100);
    return {
      order_id: order.id,
      status: "CANCELLED",
      refund_inr: refund,
      refund_percent: percent,
      message_for_user: `Order ${order.id} is cancelled. Refund: ₹${refund} (${percent}%${percent < 100 ? ", because the kitchen had started preparing it" : ""}).`,
    };
  });
}

/** Profile plus "your usuals": dishes from past, non-cancelled orders, most units ordered first. */
export async function getProfileView(userId: string): Promise<ProfileView> {
  const db = await getDb();
  const cat = await getCatalogue();
  const ctx = await loadUserContext(db, userId);
  const { rules } = getConfig();
  const limits = suggestionLimits(ctx);
  const rows = await db.select().from(orders).where(eq(orders.userId, userId)).orderBy(desc(orders.placedAt)).limit(50);
  const counts = new Map<string, number>();
  for (const o of rows) {
    if (o.cancelledAt) continue;
    for (const line of o.items) counts.set(line.dishId, (counts.get(line.dishId) ?? 0) + line.qty);
  }
  // Rows are newest first and the sort is stable, so equal counts keep the most recent dish first.
  const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const soldOut = await soldOutAmong(db, top.map(([dishId]) => dishId));
  const usuals = top.flatMap(([dishId, times]) => {
      const dish = cat.dishes.get(dishId);
      if (!dish) return [];
      const restaurant = cat.restaurants.get(dish.restaurantId)!;
      return [
        {
          dish_id: dish.id,
          name: dish.name,
          restaurant_id: restaurant.id,
          restaurant_name: restaurant.name,
          times_ordered: times,
          can_order: orderableCard(ctx.searchUser, restaurant, dish, rules, { ...limits, soldOut }) !== undefined,
        },
      ];
    });
  const now = new Date();
  // Nothing is measured from the sample address in the middle of the city, so the pod is left out for it (test users keep theirs).
  const isDefault = await isCentreDefault(ctx.location, ctx.profile.city);
  return {
    food_set: ctx.profile.foodSetAt !== null,
    diet: ctx.profile.diet,
    allergens: ctx.profile.allergens,
    untracked_allergens: ctx.profile.untrackedAllergens,
    ...(ctx.profile.budgetInr != null ? { budget_inr: ctx.profile.budgetInr } : {}),
    city: ctx.profile.city,
    deliver_to: { ...deliverTo({ label: ctx.profile.addressLabel, city: ctx.profile.city, addressLine: ctx.profile.addressLine }), is_default: isDefault, ...(isDefault && !ctx.isEval ? {} : { pod: await podView(ctx.location, ctx.profile.city) }) },
    usuals,
    recent_orders: rows.slice(0, 5).map((o) => ({
      order_id: o.id,
      restaurant_name: o.restaurantName,
      total_inr: o.totalInr,
      status: orderView(o, now).status,
      placed_at: o.placedAt.toISOString(),
    })),
  };
}
