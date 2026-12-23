import { asc, eq, sql } from "drizzle-orm";

import type { Catalogue, Dish, Restaurant } from "@/core/catalogue";
import type { Allergen, Diet } from "@/core/constants";
import { isAtLeastAsStrict, stricterDiet } from "@/core/diet";
import { computeEta, deliversTo } from "@/core/eta";
import { checkDishSafety, describeBlocks } from "@/core/guardrails";
import { computeTotals, describeReconfirm, reconfirmReasons } from "@/core/pricing";
import type { CartLine, CartView, ConstraintsResult, ConstraintsView } from "@/core/schemas";
import { getConfig } from "@/server/config";
import { getDb, type Executor, type Tx } from "@/server/db/client";
import { cartItems, carts, type CartConstraints } from "@/server/db/schema";
import { DomainError } from "@/server/errors";
import { sha256Hex } from "@/server/ids";

import { getCatalogue } from "./catalogue";
import { effectiveSafety, loadUserContext, type CartRow, type UserContext } from "./context";
import { soldOutAmong } from "./stock";

export type CartItemRow = typeof cartItems.$inferSelect;

/**
 * Locks the user's cart row for the rest of the transaction, so cart writes serialize. Signup creates the row,
 * so this is one SELECT ... FOR UPDATE, which writes no new row version; the insert only covers a missing row.
 * Call it before loadUserContext, so the context is read after the lock and cannot be stale.
 */
export async function lockCart(tx: Tx, userId: string): Promise<CartRow> {
  const lock = () => tx.select().from(carts).where(eq(carts.userId, userId)).for("update");
  const [row] = await lock();
  if (row) return row;
  await tx.insert(carts).values({ userId }).onConflictDoNothing();
  return (await lock())[0]!;
}

export async function readItems(ex: Executor, userId: string): Promise<CartItemRow[]> {
  return ex.select().from(cartItems).where(eq(cartItems.userId, userId)).orderBy(asc(cartItems.addedAt), asc(cartItems.dishId));
}

export function itemsHash(restaurantId: string | null, items: readonly { dishId: string; qty: number }[]): string {
  const lines = items.map((i) => `${i.dishId}:${i.qty}`).sort();
  return sha256Hex(`${restaurantId ?? "-"}|${lines.join(",")}`);
}

export function cartLine(dish: Dish, qty: number): CartLine {
  return {
    dish_id: dish.id,
    name: dish.name,
    qty,
    price_inr: dish.priceInr,
    line_total_inr: dish.priceInr * qty,
    veg_type: dish.vegType,
    spice_level: dish.spiceLevel,
    allergens: dish.allergens,
    prep_minutes: dish.prepMinutes,
  };
}

export function constraintsView(c: CartConstraints): ConstraintsView {
  return {
    ...(c.maxTotalInr !== undefined ? { max_total_inr: c.maxTotalInr } : {}),
    ...(c.maxEtaMinutes !== undefined ? { max_eta_minutes: c.maxEtaMinutes } : {}),
    ...(c.diet ? { diet: c.diet } : {}),
    ...(c.excludeAllergens?.length ? { exclude_allergens: c.excludeAllergens } : {}),
  };
}

/** The one wording of RESTAURANT_CLOSED, shared by add, cart view, preview and place. */
export function closedCopy(restaurantName: string): { message: string; hint: string } {
  return {
    message: `${restaurantName} is closed right now and cannot take orders.`,
    hint: "Use search_restaurants to find an open restaurant serving something similar.",
  };
}

/** The one QUANTITY_LIMIT refusal, shared by add and update, with a next step like every other refusal. */
function quantityLimit(maxQtyPerLine: number, details?: Record<string, unknown>): DomainError {
  return new DomainError("QUANTITY_LIMIT", `At most ${maxQtyPerLine} of one dish per order.`, {
    hint: `Use ${maxQtyPerLine} or fewer, or place a second order for the rest.`,
    details,
  });
}

export interface CartProblem {
  code: "ALLERGEN_CONFLICT" | "DIET_CONFLICT" | "RESTAURANT_CLOSED" | "OUT_OF_STOCK" | "OUT_OF_DELIVERY_AREA" | "CONSTRAINT_VIOLATION";
  message: string;
  hint?: string;
  dish_id?: string;
}

/** Every reason this cart cannot be ordered right now. Shared by view, preview and place. */
export function cartProblems(
  cat: Catalogue,
  ctx: UserContext,
  restaurant: Restaurant | undefined,
  items: readonly CartItemRow[],
  soldOut: ReadonlySet<string>,
): CartProblem[] {
  const problems: CartProblem[] = [];
  if (!restaurant || items.length === 0) return problems;
  const { rules } = getConfig();
  if (!restaurant.isOpen) problems.push({ code: "RESTAURANT_CLOSED", ...closedCopy(restaurant.name) });
  if (!deliversTo(ctx, restaurant, rules.deliveryRadiusKm)) {
    problems.push({ code: "OUT_OF_DELIVERY_AREA", message: `${restaurant.name} does not deliver to the user's address.` });
  }
  for (const item of items) {
    const dish = cat.dishes.get(item.dishId)!;
    const verdict = checkDishSafety(ctx.safety, dish);
    for (const block of verdict.blocks) problems.push({ code: block.code, message: `${dish.name}: ${block.message}`, dish_id: dish.id });
    if (soldOut.has(dish.id)) problems.push({ code: "OUT_OF_STOCK", message: `${dish.name} is sold out.`, dish_id: dish.id });
  }
  const lines = items.map((i) => cartLine(cat.dishes.get(i.dishId)!, i.qty));
  const total = computeTotals(lines.map((l) => ({ priceInr: l.price_inr, qty: l.qty }))).totalInr;
  if (ctx.constraints.maxTotalInr !== undefined && total > ctx.constraints.maxTotalInr) {
    problems.push({ code: "CONSTRAINT_VIOLATION", message: `Total ₹${total} is above the user's limit of ₹${ctx.constraints.maxTotalInr} for this order.` });
  }
  if (ctx.constraints.maxEtaMinutes !== undefined) {
    const eta = computeEta(lines.map((l) => l.prep_minutes), restaurant, ctx.location, rules.travelMinutesPerKm).totalMinutes;
    if (eta > ctx.constraints.maxEtaMinutes) {
      problems.push({ code: "CONSTRAINT_VIOLATION", message: `ETA ${eta} minutes is above the user's limit of ${ctx.constraints.maxEtaMinutes} minutes.` });
    }
  }
  return problems;
}

export function buildCartView(cat: Catalogue, ctx: UserContext, cart: CartRow | undefined, items: readonly CartItemRow[], soldOut: ReadonlySet<string>): CartView {
  const restaurant = cart?.restaurantId && items.length > 0 ? cat.restaurants.get(cart.restaurantId) : undefined;
  const lines = items.map((i) => cartLine(cat.dishes.get(i.dishId)!, i.qty));
  const { totalInr } = computeTotals(lines.map((l) => ({ priceInr: l.price_inr, qty: l.qty })));
  const { rules } = getConfig();
  const budget = ctx.profile.budgetInr ?? undefined;
  const reasons = reconfirmReasons(totalInr, budget, rules.highValueThresholdInr);
  const problems = cartProblems(cat, ctx, restaurant, items, soldOut);
  const notes = problems.map((p) => `${p.message} Fix this before preview_order.`);
  if (reasons.length > 0) notes.push(`place_order will ask for a second confirmation: ${describeReconfirm(totalInr, budget, reasons, rules.highValueThresholdInr)}.`);
  const eta = restaurant ? computeEta(lines.map((l) => l.prep_minutes), restaurant, ctx.location, rules.travelMinutesPerKm) : undefined;
  return {
    ...(restaurant
      ? {
          restaurant: {
            restaurant_id: restaurant.id,
            name: restaurant.name,
            is_open: restaurant.isOpen,
            can_order: !problems.some((p) => p.code === "RESTAURANT_CLOSED" || p.code === "OUT_OF_DELIVERY_AREA"),
          },
        }
      : {}),
    items: lines,
    item_count: lines.reduce((n, l) => n + l.qty, 0),
    total_inr: totalInr,
    ...(eta
      ? { eta: { prep_minutes: eta.prepMinutes, travel_minutes: eta.travelMinutes, total_minutes: eta.totalMinutes, distance_km: eta.distanceKm } }
      : {}),
    ...(budget !== undefined ? { budget_inr: budget } : {}),
    within_budget: [budget, ctx.constraints.maxTotalInr].every((limit) => limit === undefined || totalInr <= limit),
    high_value: reasons.includes("high_value"),
    reconfirmation_needed_for: reasons.map((r) => describeReconfirm(totalInr, budget, [r], rules.highValueThresholdInr)),
    constraints: constraintsView(ctx.constraints),
    version: cart?.version ?? 0,
    notes,
  };
}

export function resolveDish(cat: Catalogue, dishId: string): Dish {
  const id = dishId.trim().toUpperCase();
  const dish = cat.dishes.get(id);
  if (dish) return dish;
  throw new DomainError("DISH_NOT_FOUND", `No dish has the id "${dishId}".`, {
    hint: "Use a dish_id (like D0001) returned by search_restaurants or get_menu.",
  });
}

/** True when `given` is the restaurant's id or exact name, ignoring case. */
function namesRestaurant(cat: Catalogue, restaurantId: string, given: string): boolean {
  const g = given.trim().toLowerCase();
  return restaurantId.toLowerCase() === g || cat.restaurants.get(restaurantId)?.name.toLowerCase() === g;
}

function safeAlternatives(cat: Catalogue, ctx: UserContext, dish: Dish): { dish_id: string; name: string; price_inr: number; restaurant_id: string }[] {
  const sameRestaurant = cat.dishesByRestaurant.get(dish.restaurantId) ?? [];
  return sameRestaurant
    .filter((d) => d.id !== dish.id && checkDishSafety(ctx.safety, d).safe)
    .sort((a, b) => b.rating - a.rating || a.priceInr - b.priceInr)
    .slice(0, 3)
    .map((d) => ({ dish_id: d.id, name: d.name, price_inr: d.priceInr, restaurant_id: d.restaurantId }));
}

/** Throws the first rule that forbids putting `dish` in this user's cart. `soldOut` is read by the caller, inside its transaction. */
export function assertCanAdd(cat: Catalogue, ctx: UserContext, dish: Dish, soldOut: ReadonlySet<string>): Restaurant {
  const restaurant = cat.restaurants.get(dish.restaurantId)!;
  if (!restaurant.isOpen) {
    const { message, hint } = closedCopy(restaurant.name);
    throw new DomainError("RESTAURANT_CLOSED", message, { hint, details: { restaurant_id: restaurant.id } });
  }
  const verdict = checkDishSafety(ctx.safety, dish);
  if (!verdict.safe) {
    const allergenBlock = verdict.blocks.find((b) => b.code === "ALLERGEN_CONFLICT");
    throw new DomainError(allergenBlock ? "ALLERGEN_CONFLICT" : "DIET_CONFLICT", `${dish.name} cannot be added: ${describeBlocks(verdict.blocks)}.`, {
      hint: "Do not add this dish. Tell the user why, and offer one of the safe alternatives.",
      details: { dish_id: dish.id, safe_alternatives: safeAlternatives(cat, ctx, dish) },
    });
  }
  if (!deliversTo(ctx, restaurant, getConfig().rules.deliveryRadiusKm)) {
    throw new DomainError("OUT_OF_DELIVERY_AREA", `${restaurant.name} does not deliver to the user's address in ${ctx.city}.`, {
      hint: "Search again: search_restaurants only returns restaurants that deliver to the user.",
      details: { restaurant_id: restaurant.id },
    });
  }
  if (soldOut.has(dish.id)) {
    throw new DomainError("OUT_OF_STOCK", `${dish.name} is sold out right now.`, {
      hint: "Tell the user it is sold out and offer another dish from search_restaurants or get_menu. Do not retry this dish.",
      details: { dish_id: dish.id },
    });
  }
  return restaurant;
}

function assertWithinConstraints(cat: Catalogue, ctx: UserContext, restaurant: Restaurant, items: { dishId: string; qty: number }[]): void {
  const lines = items.map((i) => cartLine(cat.dishes.get(i.dishId)!, i.qty));
  const total = computeTotals(lines.map((l) => ({ priceInr: l.price_inr, qty: l.qty }))).totalInr;
  const limit = ctx.constraints.maxTotalInr;
  if (limit !== undefined && total > limit) {
    throw new DomainError("CONSTRAINT_VIOLATION", `That would make the total ₹${total}, above the user's limit of ₹${limit} for this order.`, {
      hint: "Pick a cheaper dish or a smaller quantity, or ask the user whether to raise the limit.",
      details: { total_inr: total, max_total_inr: limit },
    });
  }
  const etaLimit = ctx.constraints.maxEtaMinutes;
  if (etaLimit !== undefined) {
    const eta = computeEta(lines.map((l) => l.prep_minutes), restaurant, ctx.location, getConfig().rules.travelMinutesPerKm).totalMinutes;
    if (eta > etaLimit) {
      throw new DomainError("CONSTRAINT_VIOLATION", `That would make the ETA ${eta} minutes, above the user's limit of ${etaLimit} minutes.`, {
        hint: "Pick a dish with a shorter prep time or a closer restaurant, or ask the user whether to relax the limit.",
        details: { eta_minutes: eta, max_eta_minutes: etaLimit },
      });
    }
  }
}

async function bump(tx: Tx, userId: string, patch: Partial<Pick<CartRow, "restaurantId" | "constraints">>): Promise<void> {
  await tx
    .update(carts)
    .set({ ...patch, version: sql`${carts.version} + 1`, updatedAt: new Date() })
    .where(eq(carts.userId, userId));
}

async function currentView(tx: Tx, cat: Catalogue, userId: string): Promise<CartView> {
  const ctx = await loadUserContext(tx, userId);
  const items = await readItems(tx, userId);
  return buildCartView(cat, ctx, ctx.cart, items, await soldOutAmong(tx, items.map((i) => i.dishId)));
}

/**
 * A plain read: no transaction, because polling clients call it every few seconds. The profile and the items load in
 * parallel, then one stock query. A concurrent write can land between them; the next poll corrects that, and preview
 * and place recheck under the lock.
 */
export async function viewCart(userId: string): Promise<CartView> {
  const [db, cat] = await Promise.all([getDb(), getCatalogue()]);
  const [ctx, items] = await Promise.all([loadUserContext(db, userId), readItems(db, userId)]);
  return buildCartView(cat, ctx, ctx.cart, items, await soldOutAmong(db, items.map((i) => i.dishId)));
}

export async function addToCart(userId: string, input: { dishId: string; restaurantId?: string; quantity: number; replaceCart?: boolean; swap?: boolean }): Promise<CartView> {
  const db = await getDb();
  const cat = await getCatalogue();
  return db.transaction(async (tx) => {
    const cart = await lockCart(tx, userId);
    const ctx = await loadUserContext(tx, userId);
    const dish = resolveDish(cat, input.dishId);
    if (input.restaurantId && !namesRestaurant(cat, dish.restaurantId, input.restaurantId)) {
      throw new DomainError("DISH_NOT_FOUND", `Dish ${dish.id} is not on the menu of ${input.restaurantId}.`, {
        hint: `Dish ${dish.id} is from ${dish.restaurantId}. Check the ids with get_menu, or leave restaurant_id out.`,
      });
    }
    const restaurant = assertCanAdd(cat, ctx, dish, await soldOutAmong(tx, [dish.id]));
    let items = await readItems(tx, userId);
    let quantity = input.quantity;
    if (input.swap) {
      // Read under the lock, so the quantity is the one in the cart now, not the one a client saw.
      if (items.length !== 1) throw new DomainError("SWAP_NEEDS_ONE_DISH", "A dish can be swapped only when the cart holds just one dish.", { hint: "Use add_to_cart and update_cart_item to change a bigger cart." });
      quantity = items[0]!.qty;
      await tx.delete(cartItems).where(eq(cartItems.userId, userId));
      items = [];
    } else if (items.length > 0 && cart.restaurantId !== restaurant.id) {
      if (!input.replaceCart) {
        const current = cat.restaurants.get(cart.restaurantId ?? "")?.name ?? "another restaurant";
        throw new DomainError("CART_RESTAURANT_CONFLICT", `The cart already has items from ${current}. A cart holds one restaurant at a time.`, {
          hint: "Ask the user whether to replace the cart. Only if they agree, call add_to_cart again with replace_cart=true.",
          details: { cart_restaurant_id: cart.restaurantId },
        });
      }
      await tx.delete(cartItems).where(eq(cartItems.userId, userId));
      items = [];
    }
    const existing = items.find((i) => i.dishId === dish.id);
    const qty = (existing?.qty ?? 0) + quantity;
    const { maxQtyPerLine } = getConfig().rules;
    if (qty > maxQtyPerLine) {
      throw quantityLimit(maxQtyPerLine, { dish_id: dish.id, quantity_in_cart: existing?.qty ?? 0 });
    }
    const next = [...items.filter((i) => i.dishId !== dish.id), { dishId: dish.id, qty }];
    assertWithinConstraints(cat, ctx, restaurant, next);
    await tx
      .insert(cartItems)
      .values({ userId, dishId: dish.id, qty })
      .onConflictDoUpdate({ target: [cartItems.userId, cartItems.dishId], set: { qty } });
    await bump(tx, userId, { restaurantId: restaurant.id });
    return currentView(tx, cat, userId);
  });
}

/**
 * Replaces the cart's one dish with another at the same quantity, in one transaction: a refusal (unsafe, closed, over a limit)
 * rolls back, so the cart and its open confirmation stay as they were. Only Genie's swap gate calls it.
 */
export const swapCartDish = (userId: string, dishId: string): Promise<CartView> => addToCart(userId, { dishId, quantity: 1, swap: true });

export async function updateCartItem(userId: string, input: { dishId: string; quantity: number }): Promise<CartView> {
  const db = await getDb();
  const cat = await getCatalogue();
  return db.transaction(async (tx) => {
    const cart = await lockCart(tx, userId);
    const ctx = await loadUserContext(tx, userId);
    const items = await readItems(tx, userId);
    const id = input.dishId.trim().toUpperCase();
    const existing = items.find((i) => i.dishId === id);
    if (!existing) {
      throw new DomainError("NOT_IN_CART", `Dish ${input.dishId} is not in the cart.`, {
        hint: "Call view_cart to see the dish_ids in the cart, or add_to_cart to add a new dish.",
      });
    }
    const { maxQtyPerLine } = getConfig().rules;
    if (input.quantity > maxQtyPerLine) {
      throw quantityLimit(maxQtyPerLine);
    }
    if (input.quantity === 0) {
      await tx.delete(cartItems).where(sql`${cartItems.userId} = ${userId} and ${cartItems.dishId} = ${id}`);
      const remaining = items.length - 1;
      await bump(tx, userId, remaining === 0 ? { restaurantId: null } : {});
    } else {
      if (input.quantity > existing.qty) {
        // A cart built before a profile change must not grow with a dish that is now unsafe.
        assertCanAdd(cat, ctx, cat.dishes.get(id)!, await soldOutAmong(tx, [id]));
        const restaurant = cat.restaurants.get(cart.restaurantId!)!;
        assertWithinConstraints(cat, ctx, restaurant, items.map((i) => (i.dishId === id ? { dishId: id, qty: input.quantity } : i)));
      }
      await tx.update(cartItems).set({ qty: input.quantity }).where(sql`${cartItems.userId} = ${userId} and ${cartItems.dishId} = ${id}`);
      await bump(tx, userId, {});
    }
    return currentView(tx, cat, userId);
  });
}

export async function clearCart(userId: string): Promise<CartView> {
  const [db, cat] = await Promise.all([getDb(), getCatalogue()]);
  return db.transaction(async (tx) => {
    await lockCart(tx, userId);
    await tx.delete(cartItems).where(eq(cartItems.userId, userId));
    await bump(tx, userId, { restaurantId: null, constraints: {} });
    return currentView(tx, cat, userId);
  });
}

export interface ConstraintsInput {
  maxTotalInr?: number;
  maxEtaMinutes?: number;
  diet?: Diet;
  excludeAllergens?: Allergen[];
  reset?: boolean;
}

/** Records limits the user stated for this order. Merges with earlier ones; the profile is always the floor. */
export async function setCartConstraints(userId: string, input: ConstraintsInput): Promise<ConstraintsResult> {
  const db = await getDb();
  const cat = await getCatalogue();
  return db.transaction(async (tx) => {
    const cart = await lockCart(tx, userId);
    const ctx = await loadUserContext(tx, userId);
    const merged: CartConstraints = input.reset ? {} : { ...cart.constraints };
    if (input.maxTotalInr !== undefined) merged.maxTotalInr = input.maxTotalInr;
    if (input.maxEtaMinutes !== undefined) merged.maxEtaMinutes = input.maxEtaMinutes;
    if (input.diet !== undefined) merged.diet = merged.diet ? stricterDiet(merged.diet, input.diet) : input.diet;
    if (input.excludeAllergens?.length) merged.excludeAllergens = [...new Set([...(merged.excludeAllergens ?? []), ...input.excludeAllergens])];
    await bump(tx, userId, { constraints: merged });

    const effective = effectiveSafety(ctx.profile, merged);
    const after = { ...ctx, constraints: merged, ...effective, safety: { ...effective, untracked: ctx.safety.untracked } };
    const items = await readItems(tx, userId);
    const restaurant = cart.restaurantId ? cat.restaurants.get(cart.restaurantId) : undefined;
    const conflicts = cartProblems(cat, after, restaurant, items, await soldOutAmong(tx, items.map((i) => i.dishId))).map((p) => ({
      dish_id: p.dish_id ?? "",
      name: p.dish_id ? cat.dishes.get(p.dish_id)!.name : "cart",
      reason: p.message,
    }));
    const loosened = input.diet && !isAtLeastAsStrict(input.diet, ctx.profile.diet);
    return {
      constraints: constraintsView(merged),
      effective_diet: effective.diet,
      effective_allergens: effective.allergens,
      cart_conflicts: conflicts,
      note: loosened
        ? `The profile diet (${ctx.profile.diet}) still applies; per-order limits can only make it stricter.`
        : "Limits saved. They apply to add_to_cart and preview_order until the order is placed or the cart is cleared.",
    };
  });
}
