import { and, eq, gt, isNull, sql } from "drizzle-orm";

import { computeEta } from "@/core/eta";
import { computeTotals, describeReconfirm, reconfirmReasons, type ReconfirmReason } from "@/core/pricing";
import type { CartLine, PlaceResult, Preview } from "@/core/schemas";
import { buildSchedule } from "@/core/simulator";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { cartItems, carts, confirmations, orders, restaurants, type ConfirmationSnapshot, type OrderLine } from "@/server/db/schema";
import { DomainError } from "@/server/errors";
import { randomId } from "@/server/ids";

import { cartLine, cartProblems, groupLines, groupWarnings, itemsHash, lockCart, readItems } from "./cart";
import { getCatalogue } from "./catalogue";
import { contextFingerprint, deliverTo, loadUserContext } from "./context";
import { addersByDish, hostedGroupState, memberFingerprint, resolveCartOwner, scopeOf, settlePlaced } from "./groups";
import { soldOutAmong } from "./stock";

function toOrderLine(l: CartLine): OrderLine {
  return {
    dishId: l.dish_id,
    name: l.name,
    priceInr: l.price_inr,
    qty: l.qty,
    lineTotalInr: l.line_total_inr,
    vegType: l.veg_type,
    spiceLevel: l.spice_level,
    allergens: l.allergens,
    prepMinutes: l.prep_minutes,
  };
}

export function fromOrderLine(l: OrderLine): CartLine {
  return {
    dish_id: l.dishId,
    name: l.name,
    qty: l.qty,
    price_inr: l.priceInr,
    line_total_inr: l.lineTotalInr,
    veg_type: l.vegType,
    spice_level: l.spiceLevel,
    allergens: l.allergens,
    prep_minutes: l.prepMinutes,
  };
}

/** Length of the random part of a confirmation id (24 characters of 5 bits = 120 bits). */
const CONFIRMATION_ID_LENGTH = 24;
const CONFIRMATION_ID_PREFIX = "cnf";
/** Longest id place_order will look up; anything longer cannot be one of ours. */
const CONFIRMATION_ID_MAX = CONFIRMATION_ID_PREFIX.length + 1 + CONFIRMATION_ID_LENGTH;

/** "10 minutes", "1 minute", "30 seconds": the confirmation time as a person would say it. */
export function formatDuration(seconds: number): string {
  const [n, unit] = seconds >= 60 && seconds % 60 === 0 ? [seconds / 60, "minute"] : [seconds, "second"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

function describeItems(lines: readonly CartLine[]): string {
  return lines.map((l) => `${l.qty} × ${l.name} (₹${l.price_inr} each)`).join(", ");
}

/** The refusal for the first of these (non-empty) problems. */
function refusal(problems: ReturnType<typeof cartProblems>): DomainError {
  const first = problems[0]!;
  const hints: Record<string, string> = {
    OUT_OF_STOCK: "Remove this dish with update_cart_item (quantity 0), offer another dish from search_restaurants or get_menu, then call preview_order again.",
    OUT_OF_DELIVERY_AREA: "Choose a restaurant from search_restaurants, which only lists restaurants that deliver to the user.",
    ALLERGEN_CONFLICT: "Remove this dish with update_cart_item (quantity 0) and offer a safe alternative.",
    DIET_CONFLICT: "Remove this dish with update_cart_item (quantity 0) and offer a safe alternative.",
    CONSTRAINT_VIOLATION: "Adjust the cart to fit the user's limit, or ask the user whether to change the limit.",
  };
  return new DomainError(first.code, first.message, {
    hint: first.hint ?? hints[first.code],
    details: { problems: problems.map((p) => p.message) },
  });
}

/** Throws the first problem that makes the cart unorderable. Called at preview time and again at place time. */
function assertOrderable(problems: ReturnType<typeof cartProblems>): void {
  if (problems.length > 0) throw refusal(problems);
}

/** A friend in a group order may fill the cart but never preview or place it: the host pays, at the host's address. */
async function assertNotAFriend(userId: string): Promise<void> {
  if ((await resolveCartOwner(userId))?.role === "member") {
    throw new DomainError("FORBIDDEN", "Only the host can place a group order. Leave the group to order on your own.", {
      hint: "Tell the user the host must preview and place it. Do not try again.",
    });
  }
}

export async function previewOrder(userId: string): Promise<Preview> {
  await assertNotAFriend(userId);
  const db = await getDb();
  const cat = await getCatalogue();
  const { rules } = getConfig();
  return db.transaction(async (tx) => {
    const cart = await lockCart(tx, userId);
    const group = await hostedGroupState(tx, userId);
    const ctx = await loadUserContext(tx, userId);
    const scope = group && scopeOf(group, cat, userId, ctx.safety);
    const items = await readItems(tx, userId);
    if (items.length === 0 || !cart.restaurantId) {
      throw new DomainError("CART_EMPTY", "The cart is empty.", { hint: "Add dishes with add_to_cart, then call preview_order." });
    }
    const restaurant = cat.restaurants.get(cart.restaurantId)!;
    assertOrderable(cartProblems(cat, ctx, restaurant, items, await soldOutAmong(tx, items.map((i) => i.dishId)), scope?.adders));

    const lines = groupLines(items.map((i) => cartLine(cat.dishes.get(i.dishId)!, i.qty)), scope);
    const { totalInr } = computeTotals(lines.map((l) => ({ priceInr: l.price_inr, qty: l.qty })));
    const eta = computeEta(lines.map((l) => l.prep_minutes), restaurant, ctx.location, rules.travelMinutesPerKm);
    const budget = ctx.profile.budgetInr ?? undefined;
    const reasons = reconfirmReasons(totalInr, budget, rules.highValueThresholdInr);
    const why = describeReconfirm(totalInr, budget, reasons, rules.highValueThresholdInr);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + rules.confirmationTtlSeconds * 1000);
    const address = { label: ctx.profile.addressLabel, city: ctx.profile.city, lat: ctx.profile.lat, lng: ctx.profile.lng, ...(ctx.profile.addressLine ? { addressLine: ctx.profile.addressLine } : {}) };
    const snapshot: ConfirmationSnapshot = {
      restaurantId: restaurant.id,
      restaurantName: restaurant.name,
      items: lines.map(toOrderLine),
      totalInr,
      eta,
      address,
    };
    // Only the latest summary the user saw may place an order. A voided row keeps usedAt set and orderId null.
    await tx
      .update(confirmations)
      .set({ usedAt: now })
      .where(and(eq(confirmations.userId, userId), isNull(confirmations.usedAt)));
    const id = randomId(CONFIRMATION_ID_PREFIX, CONFIRMATION_ID_LENGTH);
    await tx.insert(confirmations).values({
      id,
      userId,
      cartVersion: cart.version,
      itemsHash: itemsHash(cart.restaurantId, items),
      contextHash: contextFingerprint(ctx, group && memberFingerprint(group)),
      snapshot,
      totalInr,
      reconfirmReasons: reasons,
      expiresAt,
    });

    const warnings: string[] = scope ? groupWarnings(cat, ctx, items, scope.adders) : [];
    if (ctx.profile.untrackedAllergens.length > 0) {
      warnings.push(`Twiggy's data does not track ${ctx.profile.untrackedAllergens.join(", ")}. The user should check with the restaurant.`);
    }
    if (reasons.length > 0) warnings.push(`Needs a second confirmation: ${why}.`);

    const extra = reasons.length > 0 ? ` Because ${describeReconfirm(totalInr, budget, reasons, rules.highValueThresholdInr, "user")}, I will ask you to confirm the amount once more.` : "";
    return {
      confirmation_id: id,
      expires_at: expiresAt.toISOString(),
      expires_in_seconds: rules.confirmationTtlSeconds,
      restaurant: { restaurant_id: restaurant.id, name: restaurant.name },
      items: lines,
      total_inr: totalInr,
      eta: { prep_minutes: eta.prepMinutes, travel_minutes: eta.travelMinutes, total_minutes: eta.totalMinutes, distance_km: eta.distanceKm },
      deliver_to: deliverTo(address),
      requires_reconfirmation: reasons.length > 0,
      reconfirmation_reasons: reasons,
      warnings,
      message_for_user: `Please confirm: ${describeItems(lines)} from ${restaurant.name}. Total ₹${totalInr}, arriving in about ${eta.totalMinutes} minutes at ${address.label}. Reply "yes" to place the order.${extra}`,
      next_step:
        reasons.length > 0
          ? "Show this summary and wait for the user's explicit yes. Then call place_order with this confirmation_id; it returns RECONFIRMATION_REQUIRED. Stop there: ask the user to confirm the exact amount, and call place_order with reconfirmed=true only after they say yes."
          : "Show this summary and wait for the user's explicit yes. Only then call place_order with this confirmation_id. Any change to the cart voids it.",
    };
  });
}

type PlaceOutcome =
  | { kind: "placed"; result: PlaceResult }
  | { kind: "out_of_stock"; problems: ReturnType<typeof cartProblems> }
  | { kind: "reconfirm"; totalInr: number; budget?: number; reasons: ReconfirmReason[]; armed: boolean };

/**
 * The confirmation state machine. Order of checks:
 * exists for this user → unused → unexpired → cart unchanged → address, budget and safety profile
 * unchanged → still orderable (open, delivers, every item safe and in stock) → second confirmation if above the
 * high-value threshold or over budget → consume atomically and create the order.
 */
export async function placeOrder(userId: string, input: { confirmationId: string; reconfirmed?: boolean }): Promise<PlaceResult> {
  const db = await getDb();
  const cat = await getCatalogue();
  const { rules, simSecondsPerMinute } = getConfig();
  await assertNotAFriend(userId);
  const confirmationId = input.confirmationId.trim();
  if (confirmationId === "") {
    throw new DomainError("CONFIRMATION_REQUIRED", "place_order needs the confirmation_id that preview_order returned.", {
      hint: "Call preview_order, show the summary, get the user's explicit yes, and use the confirmation_id it returns.",
    });
  }
  if (confirmationId.length > CONFIRMATION_ID_MAX) {
    throw new DomainError("CONFIRMATION_NOT_FOUND", "That confirmation_id does not exist for this user.", {
      hint: "Call preview_order, show the summary to the user, get their explicit yes, and use the confirmation_id it returns.",
    });
  }
  const outcome = await db.transaction(async (tx): Promise<PlaceOutcome> => {
    // Cart lock first, as previewOrder does: the opposite order could deadlock a concurrent preview.
    const cart = await lockCart(tx, userId);
    const group = await hostedGroupState(tx, userId);
    const [conf] = await tx
      .select()
      .from(confirmations)
      .where(and(eq(confirmations.id, confirmationId), eq(confirmations.userId, userId)))
      .for("update");
    if (!conf) {
      throw new DomainError("CONFIRMATION_NOT_FOUND", "That confirmation_id does not exist for this user.", {
        hint: "Call preview_order, show the summary to the user, get their explicit yes, and use the confirmation_id it returns.",
      });
    }
    if (conf.usedAt && !conf.orderId) {
      throw new DomainError("CONFIRMATION_EXPIRED", "This confirmation is no longer valid: a newer preview replaced it, or a dish sold out after it was made. Only the latest preview can be used.", {
        hint: "Place the order with the confirmation_id from the latest preview_order, or call preview_order again and get a fresh yes from the user.",
      });
    }
    if (conf.usedAt) {
      throw new DomainError("CONFIRMATION_USED", `This confirmation was already used to place order ${conf.orderId}.`, {
        hint: "Use track_order to follow that order. To order again, start a new cart and preview it.",
        details: { order_id: conf.orderId },
      });
    }
    const now = new Date();
    if (conf.expiresAt.getTime() <= now.getTime()) {
      throw new DomainError("CONFIRMATION_EXPIRED", `This confirmation expired. Confirmations last ${formatDuration(rules.confirmationTtlSeconds)}.`, {
        hint: "Call preview_order again, show the new summary, and get a fresh yes from the user.",
      });
    }
    const items = await readItems(tx, userId);
    if (cart.version !== conf.cartVersion || itemsHash(cart.restaurantId, items) !== conf.itemsHash) {
      throw new DomainError("CART_CHANGED", "The cart changed after this preview, so the confirmation no longer matches it.", {
        hint: "Call preview_order again and show the user the new summary before placing the order.",
      });
    }
    const ctx = await loadUserContext(tx, userId);
    if (contextFingerprint(ctx, group && memberFingerprint(group)) !== conf.contextHash) {
      throw new DomainError("CART_CHANGED", "The delivery address, budget or diet settings changed after this preview.", {
        hint: "Call preview_order again and show the user the new summary, including where it will be delivered, before placing the order.",
      });
    }
    // The catalogue may be cached on a warm instance; the open flag is read live so a late closing is refused.
    const [live] = await tx.select({ isOpen: restaurants.isOpen }).from(restaurants).where(eq(restaurants.id, conf.snapshot.restaurantId));
    // The cart's foreign key keeps the row; if it were ever gone, the restaurant counts as closed.
    /* v8 ignore next -- safety net: a missing restaurant row is treated as closed */
    const restaurant = { ...cat.restaurants.get(conf.snapshot.restaurantId)!, isOpen: live?.isOpen ?? false };
    const problems = cartProblems(cat, ctx, restaurant, items, await soldOutAmong(tx, items.map((i) => i.dishId)), group && addersByDish(group, ctx.safety));
    // Closed is always the first problem, and it is refused before the sold-out branch voids the confirmation.
    if (problems[0]?.code === "RESTAURANT_CLOSED") throw refusal(problems);
    if (problems.some((p) => p.code === "OUT_OF_STOCK")) {
      // The user said yes to a cart that can no longer be served. Void the confirmation (committed, so it is not
      // rolled back by the refusal) so the cart must change and be previewed again, even if the dish returns.
      await tx.update(confirmations).set({ usedAt: now }).where(eq(confirmations.id, conf.id));
      return { kind: "out_of_stock", problems: problems.filter((p) => p.code === "OUT_OF_STOCK") };
    }
    assertOrderable(problems);

    const reasons = conf.reconfirmReasons as ReconfirmReason[];
    const budget = ctx.profile.budgetInr ?? undefined;
    if (reasons.length > 0 && (!conf.armedAt || input.reconfirmed !== true)) {
      const armed = Boolean(conf.armedAt);
      if (!armed) await tx.update(confirmations).set({ armedAt: now }).where(eq(confirmations.id, conf.id));
      return { kind: "reconfirm", totalInr: conf.totalInr, budget, reasons, armed };
    }

    const orderId = randomId("ord", 12);
    const consumed = await tx
      .update(confirmations)
      .set({ usedAt: now, orderId })
      .where(and(eq(confirmations.id, conf.id), eq(confirmations.userId, userId), isNull(confirmations.usedAt), gt(confirmations.expiresAt, now)))
      .returning({ id: confirmations.id });
    // The row lock above already makes this impossible; the guarded update is a second line of defence.
    /* v8 ignore start -- safety net: only reachable if the row lock were bypassed */
    if (consumed.length === 0) {
      throw new DomainError("CONFIRMATION_USED", "This confirmation was just used by another request.", {
        hint: "Use track_order to see the order that was placed.",
      });
    }
    /* v8 ignore stop */
    const snap = conf.snapshot;
    const schedule = buildSchedule(now, snap.eta.prepMinutes, snap.eta.travelMinutes, simSecondsPerMinute);
    await tx.insert(orders).values({
      id: orderId,
      userId,
      restaurantId: snap.restaurantId,
      restaurantName: snap.restaurantName,
      items: snap.items,
      totalInr: snap.totalInr,
      address: snap.address,
      etaMinutes: snap.eta.totalMinutes,
      schedule,
      confirmationId: conf.id,
      placedAt: now,
    });
    await tx.delete(cartItems).where(eq(cartItems.userId, userId));
    await tx
      .update(carts)
      .set({ restaurantId: null, constraints: {}, version: sql`${carts.version} + 1`, updatedAt: now })
      .where(eq(carts.userId, userId));
    if (group) await settlePlaced(tx, group);
    const lines = snap.items.map(fromOrderLine);
    return {
      kind: "placed",
      result: {
        order_id: orderId,
        status: "PLACED",
        restaurant: { restaurant_id: snap.restaurantId, name: snap.restaurantName },
        items: lines,
        total_inr: snap.totalInr,
        eta_minutes: snap.eta.totalMinutes,
        minutes_are_simulated: true,
        seconds_per_minute: simSecondsPerMinute,
        deliver_to: deliverTo(snap.address),
        placed_at: now.toISOString(),
        message_for_user: `Order placed: ${describeItems(lines)} from ${snap.restaurantName}, ₹${snap.totalInr}. Arriving in about ${snap.eta.totalMinutes} simulated minutes (one minute lasts ${simSecondsPerMinute} real seconds). Order id ${orderId}.`,
      },
    };
  });

  if (outcome.kind === "out_of_stock") throw refusal(outcome.problems);
  if (outcome.kind === "reconfirm") {
    const why = describeReconfirm(outcome.totalInr, outcome.budget, outcome.reasons, rules.highValueThresholdInr);
    throw new DomainError("RECONFIRMATION_REQUIRED", `Stop: ask the user to confirm ₹${outcome.totalInr} before this order is placed, because ${why}.`, {
      hint: `Ask the user: "The total is ₹${outcome.totalInr} (${describeReconfirm(outcome.totalInr, outcome.budget, outcome.reasons, rules.highValueThresholdInr, "user")}). Do you still want to place this order?" Call place_order again with the same confirmation_id and reconfirmed=true only after they say yes. The yes they gave to the summary does not count: it must be a new reply to this amount.`,
      details: {
        confirmation_id: confirmationId,
        total_inr: outcome.totalInr,
        reasons: outcome.reasons,
        high_value_threshold_inr: rules.highValueThresholdInr,
        ...(outcome.budget !== undefined ? { budget_inr: outcome.budget } : {}),
      },
    });
  }
  return outcome.result;
}
