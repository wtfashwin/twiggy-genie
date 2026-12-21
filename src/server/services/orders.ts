import { and, desc, eq } from "drizzle-orm";

import { deliversTo } from "@/core/eta";
import { checkDishSafety } from "@/core/guardrails";
import type { CancelResult, OrderView, ProfileView } from "@/core/schemas";
import { deriveStatus } from "@/core/simulator";
import { getConfig } from "../config";
import { getDb } from "@/server/db/client";
import { orders } from "@/server/db/schema";
import { DomainError } from "@/server/errors";

import { getCatalogue } from "./catalogue";
import { fromOrderLine } from "./checkout";
import { loadUserContext } from "./context";

type OrderRow = typeof orders.$inferSelect;

export function orderView(order: OrderRow, now = new Date()): OrderView {
  const derived = deriveStatus(order.schedule, now, order.cancelledAt);
  return {
    order_id: order.id,
    status: derived.status,
    timeline: derived.timeline,
    eta_remaining_minutes: derived.etaRemainingMinutes,
    can_cancel: derived.canCancel,
    refund_if_cancelled_now_inr: Math.round(order.totalInr * derived.refundShareIfCancelled),
    restaurant: { restaurant_id: order.restaurantId, name: order.restaurantName },
    items: order.items.map(fromOrderLine),
    total_inr: order.totalInr,
    deliver_to: { label: order.address.label, city: order.address.city },
    placed_at: order.placedAt.toISOString(),
    ...(order.cancelledAt ? { cancelled_at: order.cancelledAt.toISOString(), refund_inr: order.refundInr ?? 0 } : {}),
  };
}

function notFound(orderId?: string): DomainError {
  return orderId
    ? new DomainError("ORDER_NOT_FOUND", `No order ${orderId} exists for this user.`, { hint: "Call track_order without an order_id to see the latest order." })
    : new DomainError("ORDER_NOT_FOUND", "This user has not placed any orders yet.");
}

/** This user's order by id, or their latest order. Another user's order is "not found". */
export async function findOrder(userId: string, orderId?: string): Promise<OrderRow> {
  const db = await getDb();
  const [order] = orderId
    ? await db.select().from(orders).where(and(eq(orders.id, orderId.trim()), eq(orders.userId, userId)))
    : await db.select().from(orders).where(eq(orders.userId, userId)).orderBy(desc(orders.placedAt)).limit(1);
  if (!order) throw notFound(orderId);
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
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, input.orderId.trim()), eq(orders.userId, userId)))
      .for("update");
    if (!order) throw notFound(input.orderId);
    if (order.cancelledAt) {
      throw new DomainError("ALREADY_CANCELLED", `Order ${order.id} is already cancelled.`, { details: { refund_inr: order.refundInr ?? 0 } });
    }
    const now = new Date();
    const derived = deriveStatus(order.schedule, now);
    if (!derived.canCancel) {
      throw new DomainError("CANNOT_CANCEL", `Order ${order.id} is ${derived.status.replaceAll("_", " ").toLowerCase()} and can no longer be cancelled.`, {
        hint: "Orders can be cancelled until they are out for delivery.",
        details: { status: derived.status },
      });
    }
    const refund = Math.round(order.totalInr * derived.refundShareIfCancelled);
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

/** Profile plus "your usuals": dishes from past, non-cancelled orders, most frequent first. */
export async function getProfileView(userId: string): Promise<ProfileView> {
  const db = await getDb();
  const cat = await getCatalogue();
  const ctx = await loadUserContext(db, userId);
  const { deliveryRadiusKm } = getConfig().rules;
  const rows = await db.select().from(orders).where(eq(orders.userId, userId)).orderBy(desc(orders.placedAt)).limit(50);
  const counts = new Map<string, { times: number; order: OrderRow }>();
  for (const o of rows) {
    if (o.cancelledAt) continue;
    for (const line of o.items) {
      const entry = counts.get(line.dishId) ?? { times: 0, order: o };
      entry.times += 1;
      counts.set(line.dishId, entry);
    }
  }
  const usuals = [...counts]
    .sort((a, b) => b[1].times - a[1].times || b[1].order.placedAt.getTime() - a[1].order.placedAt.getTime())
    .slice(0, 3)
    .flatMap(([dishId, { times, order }]) => {
      const dish = cat.dishes.get(dishId);
      if (!dish) return [];
      const restaurant = cat.restaurants.get(dish.restaurantId)!;
      return [
        {
          dish_id: dish.id,
          name: dish.name,
          restaurant_id: restaurant.id,
          restaurant_name: order.restaurantName,
          times_ordered: times,
          can_order: restaurant.isOpen && deliversTo(ctx, restaurant, deliveryRadiusKm) && checkDishSafety(ctx.safety, dish).safe,
        },
      ];
    });
  const now = new Date();
  return {
    diet: ctx.profile.diet,
    allergens: ctx.profile.allergens,
    untracked_allergens: ctx.profile.untrackedAllergens,
    ...(ctx.profile.budgetInr != null ? { budget_inr: ctx.profile.budgetInr } : {}),
    city: ctx.profile.city,
    deliver_to: { label: ctx.profile.addressLabel, city: ctx.profile.city },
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
