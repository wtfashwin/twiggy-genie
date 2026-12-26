import { eq, sql } from "drizzle-orm";

import type { Catalogue, Dish, Restaurant } from "@/core/catalogue";
import type { Allergen, Diet } from "@/core/constants";
import { isAtLeastAsStrict, stricterDiet } from "@/core/diet";
import { computeEta, deliversTo } from "@/core/eta";
import { checkDishSafety, describeBlocks } from "@/core/guardrails";
import { computeTotals, describeReconfirm, reconfirmReasons } from "@/core/pricing";
import { redactForMember } from "@/core/group";
import type { CartLine, CartView, ConstraintsResult, ConstraintsView } from "@/core/schemas";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db/client";
import { cartItems, type CartConstraints } from "@/server/db/schema";
import { DomainError } from "@/server/errors";
import { sha256Hex } from "@/server/ids";

import { bump, lockCart, readItems, type CartItemRow } from "./cart-store";
import { getCatalogue } from "./catalogue";
import { effectiveSafety, loadUserContext, type CartRow, type UserContext } from "./context";
import {
  addContribution,
  dropContributions,
  groupScopeOf,
  hostedGroupState,
  openGroupState,
  profileSafety,
  resolveCartOwner,
  setContribution,
  syncCartItems,
  type AdderMap,
  type GroupRoute,
  type GroupScope,
} from "./groups";
import { soldOutAmong } from "./stock";

export { lockCart, readItems, type CartItemRow };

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

/**
 * Every reason this cart cannot be ordered right now. Shared by view, preview and place. In a group order `adders`
 * says who added each dish, and a dish is checked against the person who eats it. A friend's refusal names only the
 * dish and the friend, never why: the reader is the host.
 */
export function cartProblems(
  cat: Catalogue,
  ctx: UserContext,
  restaurant: Restaurant | undefined,
  items: readonly CartItemRow[],
  soldOut: ReadonlySet<string>,
  adders?: AdderMap,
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
    for (const adder of adders?.get(item.dishId) ?? [{ userId: ctx.userId, name: "", isHost: true, safety: ctx.safety }]) {
      const verdict = checkDishSafety(adder.safety, dish);
      if (adder.isHost) {
        for (const block of verdict.blocks) problems.push({ code: block.code, message: `${dish.name}: ${block.message}`, dish_id: dish.id });
      } else if (!verdict.safe) {
        problems.push({ code: "CONSTRAINT_VIOLATION", message: `${dish.name} (added by ${adder.name}) is no longer suitable for the person who added it.`, dish_id: dish.id });
      }
    }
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

/** Non-blocking notes for the host: a friend's dish that holds something on the host's own allergen list. */
export function groupWarnings(cat: Catalogue, ctx: UserContext, items: readonly CartItemRow[], adders: AdderMap): string[] {
  return items.flatMap((item) => {
    const friends = (adders.get(item.dishId) ?? []).filter((a) => !a.isHost).map((a) => a.name);
    const hits = friends.length > 0 ? checkDishSafety(ctx.safety, cat.dishes.get(item.dishId)!).blocks.filter((b) => b.code === "ALLERGEN_CONFLICT") : [];
    return hits.length > 0 ? [`${cat.dishes.get(item.dishId)!.name} (added by ${friends.join(", ")}) contains something on your allergen list. It is not blocked, because you are not the one eating it.`] : [];
  });
}

/** The dish lines with who added how many, when the cart is a group's. */
export function groupLines(lines: CartLine[], scope: GroupScope | undefined): CartLine[] {
  if (!scope) return lines;
  const byDish = new Map(scope.view.items.map((i) => [i.dish_id, i.added_by]));
  return lines.map((l) => ({ ...l, added_by: byDish.get(l.dish_id) ?? [] }));
}

function memberProblems(
  cat: Catalogue,
  ctx: UserContext,
  restaurant: Restaurant | undefined,
  items: readonly CartItemRow[],
  soldOut: ReadonlySet<string>,
  scope: GroupScope,
  problems: readonly CartProblem[],
): CartProblem[] {
  const shared = problems.filter((p) => p.code === "RESTAURANT_CLOSED" || p.code === "OUT_OF_DELIVERY_AREA" || p.code === "OUT_OF_STOCK");
  const own: AdderMap = new Map(
    [...scope.adders].map(([dishId, adders]) => [dishId, adders.filter((a) => a.userId === scope.viewerId && !a.isHost)] as const).filter(([, mine]) => mine.length > 0),
  );
  const ownItems = items.filter((i) => own.has(i.dishId));
  const ownProblems = cartProblems(cat, ctx, restaurant, ownItems, new Set(), own).filter((p) => p.code === "CONSTRAINT_VIOLATION" && p.dish_id !== undefined);
  return [...shared, ...ownProblems];
}

/** `scope` is set while the cart belongs to a group; a viewer who is not the cart's owner gets the member's redacted view. */
export function buildCartView(cat: Catalogue, ctx: UserContext, cart: CartRow | undefined, items: readonly CartItemRow[], soldOut: ReadonlySet<string>, scope?: GroupScope): CartView {
  const restaurant = cart?.restaurantId && items.length > 0 ? cat.restaurants.get(cart.restaurantId) : undefined;
  const isMember = scope !== undefined && scope.viewerId !== ctx.userId;
  const lines = groupLines(items.map((i) => cartLine(cat.dishes.get(i.dishId)!, i.qty)), scope);
  const { totalInr } = computeTotals(lines.map((l) => ({ priceInr: l.price_inr, qty: l.qty })));
  const { rules } = getConfig();
  const budget = ctx.profile.budgetInr ?? undefined;
  const reasons = reconfirmReasons(totalInr, budget, rules.highValueThresholdInr);
  const problems = cartProblems(cat, ctx, restaurant, items, soldOut, scope?.adders);
  // A member sees the notes about the restaurant and stock, and the dishes they added checked against themselves
  // only: a dish the host also added is checked against the host too, and that note would name the host's allergen or diet.
  const visible = isMember ? memberProblems(cat, ctx, restaurant, items, soldOut, scope, problems) : problems;
  const notes = visible.map((p) => `${p.message} Fix this before preview_order.`);
  if (!isMember && reasons.length > 0) notes.push(`place_order will ask for a second confirmation: ${describeReconfirm(totalInr, budget, reasons, rules.highValueThresholdInr)}.`);
  const eta = restaurant ? computeEta(lines.map((l) => l.prep_minutes), restaurant, ctx.location, rules.travelMinutesPerKm) : undefined;
  const view: CartView = {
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
    ...(scope ? { group: scope.view } : {}),
  };
  return isMember ? redactForMember(view, reasons.includes("high_value") ? [describeReconfirm(totalInr, undefined, ["high_value"], rules.highValueThresholdInr)] : []) : view;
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
export function assertCanAdd(cat: Catalogue, ctx: UserContext, dish: Dish, soldOut: ReadonlySet<string>, friend = false): Restaurant {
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
    throw new DomainError("OUT_OF_DELIVERY_AREA", `${restaurant.name} does not deliver to ${friend ? "the host's address" : `the user's address in ${ctx.city}`}.`, {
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

function hostLimit(): DomainError {
  return new DomainError("CONSTRAINT_VIOLATION", "That would go over the limit the host set for this order.", {
    hint: "Pick a cheaper dish, a smaller quantity or a faster one. Only the host can change the limit.",
  });
}

/** A friend is told only that the host set a limit: the numbers are the host's own. */
function assertWithinConstraints(cat: Catalogue, ctx: UserContext, restaurant: Restaurant, items: { dishId: string; qty: number }[], friend = false): void {
  const lines = items.map((i) => cartLine(cat.dishes.get(i.dishId)!, i.qty));
  const total = computeTotals(lines.map((l) => ({ priceInr: l.price_inr, qty: l.qty }))).totalInr;
  const limit = ctx.constraints.maxTotalInr;
  if (limit !== undefined && total > limit) {
    if (friend) throw hostLimit();
    // The amount over is what the next pick must shed; without it a model retries a dish of the same price.
    const over = total - limit;
    throw new DomainError("CONSTRAINT_VIOLATION", `That would make the total ₹${total}, ₹${over} over the user's limit of ₹${limit} for this order.`, {
      hint: `Cut at least ₹${over} from the order with a cheaper dish or a smaller quantity, or ask the user whether to raise the limit.`,
      details: { total_inr: total, max_total_inr: limit, over_by_inr: over },
    });
  }
  const etaLimit = ctx.constraints.maxEtaMinutes;
  if (etaLimit !== undefined) {
    const eta = computeEta(lines.map((l) => l.prep_minutes), restaurant, ctx.location, getConfig().rules.travelMinutesPerKm).totalMinutes;
    if (eta > etaLimit) {
      if (friend) throw hostLimit();
      throw new DomainError("CONSTRAINT_VIOLATION", `That would make the ETA ${eta} minutes, above the user's limit of ${etaLimit} minutes.`, {
        hint: "Pick a dish with a shorter prep time or a closer restaurant, or ask the user whether to relax the limit.",
        details: { eta_minutes: eta, max_eta_minutes: etaLimit },
      });
    }
  }
}

/** The cart `viewerId` sees: their own, or the host's when `route` says they are in a group. Reads on `ex`. */
async function cartViewFor(ex: Parameters<typeof loadUserContext>[0], cat: Catalogue, viewerId: string, route: GroupRoute | undefined): Promise<CartView> {
  const ownerId = route?.hostId ?? viewerId;
  const [ctx, items] = await Promise.all([loadUserContext(ex, ownerId), readItems(ex, ownerId)]);
  const [soldOut, scope] = await Promise.all([soldOutAmong(ex, items.map((i) => i.dishId)), route ? groupScopeOf(ex, cat, route, viewerId, ctx.safety) : undefined]);
  return buildCartView(cat, ctx, ctx.cart, items, soldOut, scope);
}

/**
 * A plain read: no transaction, because polling clients call it every few seconds. The profile and the items load in
 * parallel, then one stock query. A concurrent write can land between them; the next poll corrects that, and preview
 * and place recheck under the lock. In a group order this is the shared cart.
 */
export async function viewCart(userId: string): Promise<CartView> {
  const [db, cat, route] = await Promise.all([getDb(), getCatalogue(), resolveCartOwner(userId)]);
  return cartViewFor(db, cat, userId, route);
}

export async function addToCart(userId: string, input: { dishId: string; restaurantId?: string; quantity: number; replaceCart?: boolean; swap?: boolean }): Promise<CartView> {
  const [db, cat, route] = await Promise.all([getDb(), getCatalogue(), resolveCartOwner(userId)]);
  const ownerId = route?.hostId ?? userId;
  return db.transaction(async (tx) => {
    const cart = await lockCart(tx, ownerId);
    // Read again under the lock: the group may have ended, or the caller may have started one, since the route was resolved.
    const state = route ? await openGroupState(tx, route.groupId, userId) : await hostedGroupState(tx, userId);
    const hostCtx = await loadUserContext(tx, ownerId);
    // A friend's dish is checked against the friend's diet and allergens; the address, limits and ETA stay the host's.
    const adder = state?.members.find((m) => m.userId === userId);
    const ctx = adder && adder.userId !== ownerId ? { ...hostCtx, safety: profileSafety(adder) } : hostCtx;
    const dish = resolveDish(cat, input.dishId);
    if (input.restaurantId && !namesRestaurant(cat, dish.restaurantId, input.restaurantId)) {
      throw new DomainError("DISH_NOT_FOUND", `Dish ${dish.id} is not on the menu of ${input.restaurantId}.`, {
        hint: `Dish ${dish.id} is from ${dish.restaurantId}. Check the ids with get_menu, or leave restaurant_id out.`,
      });
    }
    const friend = userId !== ownerId;
    const restaurant = assertCanAdd(cat, ctx, dish, await soldOutAmong(tx, [dish.id]), friend);
    let items = await readItems(tx, ownerId);
    const clearLines = async () => {
      if (state) await dropContributions(tx, state.group.id);
      else await tx.delete(cartItems).where(eq(cartItems.userId, ownerId));
    };
    let quantity = input.quantity;
    if (input.swap) {
      // Read under the lock, so the quantity is the one in the cart now, not the one a client saw.
      if (items.length !== 1 || state?.contributions.some((c) => c.userId !== userId)) {
        throw new DomainError("SWAP_NEEDS_ONE_DISH", "A dish can be swapped only when the cart holds just one dish.", { hint: "Use add_to_cart and update_cart_item to change a bigger cart." });
      }
      quantity = items[0]!.qty;
      await clearLines();
      items = [];
    } else if (items.length > 0 && cart.restaurantId !== restaurant.id) {
      if (!input.replaceCart || (state && userId !== ownerId)) {
        const current = cat.restaurants.get(cart.restaurantId ?? "")?.name ?? "another restaurant";
        throw new DomainError("CART_RESTAURANT_CONFLICT", `The cart already has items from ${current}. A cart holds one restaurant at a time.`, {
          hint: state && userId !== ownerId
            ? "A group order holds one restaurant. Choose a dish from that restaurant; only the host can start a new cart."
            : "Ask the user whether to replace the cart. Only if they agree, call add_to_cart again with replace_cart=true.",
          details: { cart_restaurant_id: cart.restaurantId },
        });
      }
      await clearLines();
      items = [];
    }
    const existing = items.find((i) => i.dishId === dish.id);
    const qty = (existing?.qty ?? 0) + quantity;
    const { maxQtyPerLine } = getConfig().rules;
    if (qty > maxQtyPerLine) {
      throw quantityLimit(maxQtyPerLine, { dish_id: dish.id, quantity_in_cart: existing?.qty ?? 0 });
    }
    const next = [...items.filter((i) => i.dishId !== dish.id), { dishId: dish.id, qty }];
    assertWithinConstraints(cat, ctx, restaurant, next, friend);
    if (state) {
      await addContribution(tx, state.group.id, userId, dish.id, quantity);
      await syncCartItems(tx, ownerId, state.group.id);
    } else {
      await tx
        .insert(cartItems)
        .values({ userId, dishId: dish.id, qty })
        .onConflictDoUpdate({ target: [cartItems.userId, cartItems.dishId], set: { qty } });
    }
    await bump(tx, ownerId, { restaurantId: restaurant.id });
    return cartViewFor(tx, cat, userId, route);
  });
}

/**
 * Replaces the cart's one dish with another at the same quantity, in one transaction: a refusal (unsafe, closed, over a limit)
 * rolls back, so the cart and its open confirmation stay as they were. Only Genie's swap gate calls it.
 */
export const swapCartDish = (userId: string, dishId: string): Promise<CartView> => addToCart(userId, { dishId, quantity: 1, swap: true });

/** Sets the quantity of a dish. In a group order it changes the caller's own share, never a friend's. */
export async function updateCartItem(userId: string, input: { dishId: string; quantity: number }): Promise<CartView> {
  const [db, cat, route] = await Promise.all([getDb(), getCatalogue(), resolveCartOwner(userId)]);
  const ownerId = route?.hostId ?? userId;
  return db.transaction(async (tx) => {
    const cart = await lockCart(tx, ownerId);
    const state = route ? await openGroupState(tx, route.groupId, userId) : await hostedGroupState(tx, userId);
    const hostCtx = await loadUserContext(tx, ownerId);
    const adder = state?.members.find((m) => m.userId === userId);
    const ctx = adder && adder.userId !== ownerId ? { ...hostCtx, safety: profileSafety(adder) } : hostCtx;
    const items = await readItems(tx, ownerId);
    const id = input.dishId.trim().toUpperCase();
    const line = items.find((i) => i.dishId === id);
    const own = state ? state.contributions.find((c) => c.userId === userId && c.dishId === id) : line;
    if (!line || !own) {
      throw new DomainError("NOT_IN_CART", `Dish ${input.dishId} is not in the cart.`, {
        hint: state ? "Call view_cart to see which dishes you added. You can change only your own." : "Call view_cart to see the dish_ids in the cart, or add_to_cart to add a new dish.",
      });
    }
    const { maxQtyPerLine } = getConfig().rules;
    // The limit is per dish for the whole order, so a friend's share counts toward it.
    if (input.quantity > maxQtyPerLine || line.qty - own.qty + input.quantity > maxQtyPerLine) {
      throw quantityLimit(maxQtyPerLine);
    }
    if (input.quantity === 0) {
      if (state) {
        await setContribution(tx, state.group.id, userId, id, 0);
        const remaining = await syncCartItems(tx, ownerId, state.group.id);
        await bump(tx, ownerId, remaining === 0 ? { restaurantId: null } : {});
      } else {
        await tx.delete(cartItems).where(sql`${cartItems.userId} = ${userId} and ${cartItems.dishId} = ${id}`);
        await bump(tx, userId, items.length - 1 === 0 ? { restaurantId: null } : {});
      }
    } else {
      if (input.quantity > own.qty) {
        // A cart built before a profile change must not grow with a dish that is now unsafe.
        assertCanAdd(cat, ctx, cat.dishes.get(id)!, await soldOutAmong(tx, [id]), userId !== ownerId);
        const restaurant = cat.restaurants.get(cart.restaurantId!)!;
        assertWithinConstraints(cat, ctx, restaurant, items.map((i) => (i.dishId === id ? { dishId: id, qty: i.qty - own.qty + input.quantity } : i)), userId !== ownerId);
      }
      if (state) {
        await setContribution(tx, state.group.id, userId, id, input.quantity);
        await syncCartItems(tx, ownerId, state.group.id);
      } else {
        await tx.update(cartItems).set({ qty: input.quantity }).where(sql`${cartItems.userId} = ${userId} and ${cartItems.dishId} = ${id}`);
      }
      await bump(tx, ownerId);
    }
    return cartViewFor(tx, cat, userId, route);
  });
}

/** Empties the cart. In a group order the host empties the shared cart; a friend removes only their own dishes. */
export async function clearCart(userId: string): Promise<CartView> {
  const [db, cat, route] = await Promise.all([getDb(), getCatalogue(), resolveCartOwner(userId)]);
  const ownerId = route?.hostId ?? userId;
  return db.transaction(async (tx) => {
    await lockCart(tx, ownerId);
    const state = route ? await openGroupState(tx, route.groupId, userId) : await hostedGroupState(tx, userId);
    if (state && userId !== ownerId) {
      await dropContributions(tx, state.group.id, [userId]);
      const remaining = await syncCartItems(tx, ownerId, state.group.id);
      await bump(tx, ownerId, remaining === 0 ? { restaurantId: null } : {});
    } else {
      if (state) await dropContributions(tx, state.group.id);
      await tx.delete(cartItems).where(eq(cartItems.userId, ownerId));
      await bump(tx, ownerId, { restaurantId: null, constraints: {} });
    }
    return cartViewFor(tx, cat, userId, route);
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
