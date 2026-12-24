import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";

import type { Catalogue } from "@/core/catalogue";
import { GROUP_MEMBERS_MIN, type GroupRole } from "@/core/constants";
import type { SafetyProfile } from "@/core/guardrails";
import { groupFingerprintInput, memberName, parseGroupCode, type MemberSafety } from "@/core/group";
import type { GroupView } from "@/core/schemas";
import { getConfig, type RateLimit } from "@/server/config";
import { getDb, type Executor, type Tx } from "@/server/db/client";
import { cartItems, groupContributions, groupMembers, groupOrders, profiles, users } from "@/server/db/schema";
import { DomainError } from "@/server/errors";
import { newGroupToken, randomId, sha256Hex } from "@/server/ids";

import { bump, lockCart, readItems } from "./cart-store";
import { getCatalogue } from "./catalogue";
import { loadUserContext } from "./context";
import { hitRateLimit } from "./telemetry";

/**
 * Group orders. The cart being filled is the host's normal cart, so preview, place, the version, the hash and the
 * second confirmation work as they do for any cart. A group adds who is in it and who added what, and the rule that
 * cart_items.qty of the host's cart equals the sum of group_contributions for that dish. Every write below runs in
 * a transaction that holds the host's cart lock (taken first, as preview and place do), which keeps that rule true.
 */

export type GroupRow = typeof groupOrders.$inferSelect;

export interface GroupMember extends MemberSafety {
  role: GroupRole;
  /** Display name after safeName: the only form other members or a model ever see. */
  name: string;
}

export interface Contribution {
  userId: string;
  dishId: string;
  qty: number;
}

export interface GroupState {
  group: GroupRow;
  /** Host first, then in join order. */
  members: GroupMember[];
  contributions: Contribution[];
}

/** Where a signed-in user's cart lives: the host's cart when they are in an open group. */
export interface GroupRoute {
  groupId: string;
  hostId: string;
  role: GroupRole;
}

export const shareUrl = (origin: string, token: string): string => `${origin}/group/${token}`;

function limited(retryAfterSeconds: number): DomainError {
  return new DomainError("RATE_LIMITED", "Too many group order attempts. Wait a moment and try again.", { details: { retry_after_seconds: retryAfterSeconds } });
}

async function limit(key: string, rule: RateLimit): Promise<void> {
  const hit = await hitRateLimit(key, rule);
  if (!hit.allowed) throw limited(hit.retryAfterSeconds);
}

export const groupNotFound = () =>
  new DomainError("GROUP_NOT_FOUND", "No open group order matches that.", {
    hint: "Ask the host for a new link: this one is wrong, expired, closed or replaced.",
  });

const closed = () =>
  new DomainError("GROUP_CLOSED", "This group order has ended.", { hint: "Its items are no longer in a shared cart. Use view_cart to see your own cart." });

function isUniqueViolation(error: unknown): boolean {
  for (let e = error as { code?: string; cause?: unknown } | undefined; e; e = e.cause as typeof e) if (e.code === "23505") return true;
  return false;
}

const alreadyIn = () =>
  new DomainError("ALREADY_IN_GROUP", "You are already in a group order.", { hint: "Leave it first (leave_group_order), then start or join another." });

export async function readGroupState(ex: Executor, groupId: string): Promise<GroupState | undefined> {
  const [group] = await ex.select().from(groupOrders).where(eq(groupOrders.id, groupId));
  if (!group) return undefined;
  const rows = await ex
    .select({ userId: groupMembers.userId, role: groupMembers.role, name: users.displayName, diet: profiles.diet, allergens: profiles.allergens, untracked: profiles.untrackedAllergens })
    .from(groupMembers)
    .innerJoin(users, eq(users.id, groupMembers.userId))
    .innerJoin(profiles, eq(profiles.userId, groupMembers.userId))
    .where(eq(groupMembers.groupId, groupId))
    .orderBy(asc(groupMembers.role), asc(groupMembers.joinedAt), asc(groupMembers.userId));
  const members = rows.map((r, i): GroupMember => {
    const role = r.role as GroupRole;
    return { userId: r.userId, role, name: memberName(r.name, role, i + 1), diet: r.diet, allergens: r.allergens, untracked: r.untracked };
  });
  const contributions = await ex
    .select({ userId: groupContributions.userId, dishId: groupContributions.dishId, qty: groupContributions.qty })
    .from(groupContributions)
    .where(eq(groupContributions.groupId, groupId))
    .orderBy(asc(groupContributions.addedAt), asc(groupContributions.dishId), asc(groupContributions.userId));
  return { group, members, contributions };
}

/** The group, read under the host's cart lock, which the caller holds. Refuses when it ended or expired meanwhile, or the user left it. */
export async function openGroupState(tx: Tx, groupId: string, userId: string): Promise<GroupState> {
  const state = await readGroupState(tx, groupId);
  if (!state || state.group.status !== "open" || state.group.expiresAt.getTime() <= Date.now() || !state.members.some((m) => m.userId === userId)) throw closed();
  return state;
}

/** The open group a host is running, read under that host's cart lock. */
export async function hostedGroupState(tx: Tx, hostId: string): Promise<GroupState | undefined> {
  const [row] = await tx.select({ id: groupOrders.id }).from(groupOrders).where(and(eq(groupOrders.hostId, hostId), eq(groupOrders.status, "open")));
  return row ? openGroupState(tx, row.id, hostId) : undefined;
}

/** What a member eats: their profile. The host's own share uses the host's safety for this order, which includes the order's limits. */
export const profileSafety = (m: MemberSafety): SafetyProfile => ({ diet: m.diet, allergens: m.allergens, untracked: m.untracked });

export interface Adder {
  userId: string;
  name: string;
  isHost: boolean;
  safety: SafetyProfile;
}

/** For each dish in the cart, who added it and the safety profile it is checked against. */
export type AdderMap = ReadonlyMap<string, readonly Adder[]>;

export function addersByDish(state: GroupState, hostSafety: SafetyProfile): AdderMap {
  const byUser = new Map(state.members.map((m) => [m.userId, m]));
  const out = new Map<string, Adder[]>();
  for (const c of state.contributions) {
    const m = byUser.get(c.userId);
    if (!m) continue;
    const isHost = m.role === "host";
    out.set(c.dishId, [...(out.get(c.dishId) ?? []), { userId: m.userId, name: m.name, isHost, safety: isHost ? hostSafety : profileSafety(m) }]);
  }
  return out;
}

/** Everything a cart view or preview needs to show a group: the state, the view for this reader and the adders by dish. */
export interface GroupScope {
  state: GroupState;
  view: GroupView;
  adders: AdderMap;
  viewerId: string;
}

/** The group as `viewerId` sees it, read on `ex`. Refuses when the group ended or the viewer left since the route was resolved. */
export async function groupScopeOf(ex: Executor, cat: Catalogue, route: GroupRoute, viewerId: string, hostSafety: SafetyProfile): Promise<GroupScope> {
  const state = await readGroupState(ex, route.groupId);
  if (state?.group.status !== "open" || !state.members.some((m) => m.userId === viewerId)) throw closed();
  return scopeOf(state, cat, viewerId, hostSafety);
}

export function scopeOf(state: GroupState, cat: Catalogue, viewerId: string, hostSafety: SafetyProfile): GroupScope {
  return { state, view: groupViewOf(state, cat, viewerId), adders: addersByDish(state, hostSafety), viewerId };
}

export function memberFingerprint(state: GroupState): unknown {
  return groupFingerprintInput(state.members);
}

export function groupViewOf(state: GroupState, cat: Catalogue, viewerId: string): GroupView {
  const nameOf = new Map(state.members.map((m) => [m.userId, m.name]));
  const lines = new Map<string, { dish_id: string; name: string; qty: number; added_by: { name: string; qty: number }[] }>();
  for (const c of state.contributions) {
    const line = lines.get(c.dishId) ?? { dish_id: c.dishId, name: cat.dishes.get(c.dishId)!.name, qty: 0, added_by: [] };
    line.qty += c.qty;
    line.added_by.push({ name: nameOf.get(c.userId) ?? "Former member", qty: c.qty });
    lines.set(c.dishId, line);
  }
  return {
    group_id: state.group.id,
    role: state.members.find((m) => m.userId === viewerId)?.role ?? "member",
    expires_at: state.group.expiresAt.toISOString(),
    max_members: state.group.maxMembers,
    link_active: state.group.tokenHash !== null,
    members: state.members.map((m) => ({
      name: m.name,
      role: m.role,
      item_count: state.contributions.filter((c) => c.userId === m.userId).reduce((n, c) => n + c.qty, 0),
      is_you: m.userId === viewerId,
    })),
    items: [...lines.values()],
  };
}

/** Rewrites cart_items of the host's cart from the contributions (insert, update, delete), and returns how many lines remain. */
export async function syncCartItems(tx: Tx, hostId: string, groupId: string): Promise<number> {
  await tx.execute(sql`
    insert into ${cartItems} (user_id, dish_id, qty)
    select ${hostId}, dish_id, sum(qty)::int from ${groupContributions} where group_id = ${groupId} group by dish_id
    on conflict (user_id, dish_id) do update set qty = excluded.qty
  `);
  await tx.execute(sql`
    delete from ${cartItems} where user_id = ${hostId}
    and dish_id not in (select dish_id from ${groupContributions} where group_id = ${groupId})
  `);
  return (await readItems(tx, hostId)).length;
}

/** Adds `qty` to what this member has put in for the dish. */
export async function addContribution(tx: Tx, groupId: string, userId: string, dishId: string, qty: number): Promise<void> {
  await tx
    .insert(groupContributions)
    .values({ groupId, userId, dishId, qty })
    .onConflictDoUpdate({ target: [groupContributions.groupId, groupContributions.userId, groupContributions.dishId], set: { qty: sql`${groupContributions.qty} + ${qty}` } });
}

/** Sets one member's quantity of one dish; 0 removes it. */
export async function setContribution(tx: Tx, groupId: string, userId: string, dishId: string, qty: number): Promise<void> {
  const key = and(eq(groupContributions.groupId, groupId), eq(groupContributions.userId, userId), eq(groupContributions.dishId, dishId));
  if (qty === 0) await tx.delete(groupContributions).where(key);
  else await tx.update(groupContributions).set({ qty }).where(key);
}

/** Removes every contribution of the given members (all members when `userIds` is omitted). */
export async function dropContributions(tx: Tx, groupId: string, userIds?: string[]): Promise<void> {
  if (userIds?.length === 0) return;
  await tx.delete(groupContributions).where(and(eq(groupContributions.groupId, groupId), userIds ? inArray(groupContributions.userId, userIds) : undefined));
}

/** Ends a group. Friends' items leave the host's cart (the host keeps their own); members go back to their own carts. */
async function endGroup(tx: Tx, state: GroupState, reason: "host_closed" | "expired" | "placed"): Promise<void> {
  const { group } = state;
  if (reason !== "placed") {
    await dropContributions(tx, group.id, state.members.filter((m) => m.role !== "host").map((m) => m.userId));
    const remaining = await syncCartItems(tx, group.hostId, group.id);
    await bump(tx, group.hostId, remaining === 0 ? { restaurantId: null } : {});
  }
  await dropContributions(tx, group.id);
  await tx.delete(groupMembers).where(eq(groupMembers.groupId, group.id));
  await tx
    .update(groupOrders)
    .set({ status: reason === "placed" ? "placed" : "closed", closedAt: new Date(), closedReason: reason, tokenHash: null })
    .where(eq(groupOrders.id, group.id));
}

/** Called inside place_order's transaction, after the order exists and the host's cart is emptied. */
export const settlePlaced = (tx: Tx, state: GroupState): Promise<void> => endGroup(tx, state, "placed");

async function removeMember(tx: Tx, state: GroupState, userId: string): Promise<void> {
  const { group } = state;
  await dropContributions(tx, group.id, [userId]);
  const remaining = await syncCartItems(tx, group.hostId, group.id);
  await bump(tx, group.hostId, remaining === 0 ? { restaurantId: null } : {});
  await tx.delete(groupMembers).where(eq(groupMembers.userId, userId));
}

/**
 * The group a user's cart actions belong to, or undefined for their own cart. A group past its expiry is closed first
 * (committed here), so the caller then sees ordinary carts and the friends' items are gone from the host's.
 */
export async function resolveCartOwner(userId: string): Promise<GroupRoute | undefined> {
  const db = await getDb();
  const [row] = await db
    .select({ groupId: groupOrders.id, hostId: groupOrders.hostId, role: groupMembers.role, expiresAt: groupOrders.expiresAt })
    .from(groupMembers)
    .innerJoin(groupOrders, eq(groupOrders.id, groupMembers.groupId))
    .where(and(eq(groupMembers.userId, userId), eq(groupOrders.status, "open")));
  if (!row) return undefined;
  if (row.expiresAt.getTime() > Date.now()) return { groupId: row.groupId, hostId: row.hostId, role: row.role as GroupRole };
  await db.transaction(async (tx) => {
    await lockCart(tx, row.hostId);
    const state = await readGroupState(tx, row.groupId);
    if (state?.group.status === "open" && state.group.expiresAt.getTime() <= Date.now()) await endGroup(tx, state, "expired");
  });
  return undefined;
}

export interface StartOptions {
  maxMembers?: number;
  ttlMinutes?: number;
}

const clamp = (value: number | undefined, min: number, max: number) => Math.min(max, Math.max(min, value ?? max));

/** Starts a group around the host's current cart. The raw link token is returned here and never again. */
export async function startGroup(hostId: string, options: StartOptions = {}): Promise<{ view: GroupView; token: string }> {
  const { group: config, rateLimits } = getConfig();
  await limit(`group-write:${hostId}`, rateLimits.groupWriteUser);
  const [db, cat] = await Promise.all([getDb(), getCatalogue()]);
  const token = newGroupToken();
  const id = randomId("grp", 12);
  try {
    const state = await db.transaction(async (tx) => {
      await lockCart(tx, hostId);
      await loadUserContext(tx, hostId);
      if ((await tx.select({ id: groupMembers.userId }).from(groupMembers).where(eq(groupMembers.userId, hostId))).length > 0) throw alreadyIn();
      await tx.insert(groupOrders).values({
        id,
        hostId,
        tokenHash: sha256Hex(token),
        maxMembers: clamp(options.maxMembers, GROUP_MEMBERS_MIN, config.maxMembers),
        expiresAt: new Date(Date.now() + clamp(options.ttlMinutes, 1, config.linkTtlMinutes) * 60_000),
      });
      await tx.insert(groupMembers).values({ userId: hostId, groupId: id, role: "host" });
      const items = await readItems(tx, hostId);
      if (items.length > 0) await tx.insert(groupContributions).values(items.map((i) => ({ groupId: id, userId: hostId, dishId: i.dishId, qty: i.qty })));
      await bump(tx, hostId);
      return (await readGroupState(tx, id))!;
    });
    return { view: groupViewOf(state, cat, hostId), token };
  } catch (error) {
    throw isUniqueViolation(error) ? alreadyIn() : error;
  }
}

/** Host only. Replaces the link (the old one stops working at once), or with `revokeOnly` removes it; members stay either way. */
export async function shareGroup(hostId: string, options: { revokeOnly?: boolean } = {}): Promise<{ view: GroupView; token?: string }> {
  await limit(`group-write:${hostId}`, getConfig().rateLimits.groupWriteUser);
  const route = await resolveCartOwner(hostId);
  if (!route) throw groupNotFound();
  if (route.role !== "host") throw new DomainError("FORBIDDEN", "Only the host can change the group link.", { hint: "Ask the host to share a new link." });
  const [db, cat] = await Promise.all([getDb(), getCatalogue()]);
  const token = options.revokeOnly ? undefined : newGroupToken();
  const state = await db.transaction(async (tx) => {
    await lockCart(tx, hostId);
    const open = await openGroupState(tx, route.groupId, hostId);
    await tx.update(groupOrders).set({ tokenHash: token ? sha256Hex(token) : null }).where(eq(groupOrders.id, open.group.id));
    return (await readGroupState(tx, open.group.id))!;
  });
  return { view: groupViewOf(state, cat, hostId), ...(token ? { token } : {}) };
}

/** Joins by the pasted link or code. Every wrong, old, closed or replaced code gets the same GROUP_NOT_FOUND. */
export async function joinGroup(userId: string, code: string): Promise<GroupView> {
  await limit(`group-join:${userId}`, getConfig().rateLimits.groupJoinUser);
  const token = parseGroupCode(code);
  if (!token) throw groupNotFound();
  const [db, cat] = await Promise.all([getDb(), getCatalogue()]);
  const hash = sha256Hex(token);
  const [found] = await db.select({ id: groupOrders.id, hostId: groupOrders.hostId }).from(groupOrders).where(and(eq(groupOrders.tokenHash, hash), eq(groupOrders.status, "open")));
  if (!found) throw groupNotFound();
  try {
    const state = await db.transaction(async (tx) => {
      await lockCart(tx, found.hostId);
      // Read again under the lock: the host may have rotated the link, closed the group or filled it since.
      const [group] = await tx
        .select()
        .from(groupOrders)
        .where(and(eq(groupOrders.id, found.id), eq(groupOrders.tokenHash, hash), eq(groupOrders.status, "open"), gt(groupOrders.expiresAt, new Date())));
      if (!group) throw groupNotFound();
      await loadUserContext(tx, userId);
      if ((await tx.select({ id: groupMembers.userId }).from(groupMembers).where(eq(groupMembers.userId, userId))).length > 0) throw alreadyIn();
      const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(groupMembers).where(eq(groupMembers.groupId, group.id));
      if (count! >= group.maxMembers) {
        throw new DomainError("GROUP_FULL", "This group order is full.", { hint: "Ask the host to start a group with more room, or order on your own." });
      }
      await tx.insert(groupMembers).values({ userId, groupId: group.id, role: "member" });
      await bump(tx, group.hostId);
      return (await readGroupState(tx, group.id))!;
    });
    return groupViewOf(state, cat, userId);
  } catch (error) {
    throw isUniqueViolation(error) ? alreadyIn() : error;
  }
}

/** A member leaves, taking their items out; the host's call closes the group. A user in no group gets a quiet no-op. */
export async function leaveGroup(userId: string): Promise<void> {
  const route = await resolveCartOwner(userId);
  if (!route) return;
  const db = await getDb();
  await db.transaction(async (tx) => {
    await lockCart(tx, route.hostId);
    const state = await readGroupState(tx, route.groupId);
    if (state?.group.status !== "open" || !state.members.some((m) => m.userId === userId)) return;
    if (route.role === "host") await endGroup(tx, state, "host_closed");
    else await removeMember(tx, state, userId);
  });
}

/** The caller's group, or undefined when they are in none. */
export async function currentGroup(userId: string): Promise<GroupView | undefined> {
  const route = await resolveCartOwner(userId);
  if (!route) return undefined;
  const [db, cat] = await Promise.all([getDb(), getCatalogue()]);
  const state = await readGroupState(db, route.groupId);
  if (state?.group.status !== "open" || !state.members.some((m) => m.userId === userId)) return undefined;
  return groupViewOf(state, cat, userId);
}

/** Closes expired open groups; the daily cleanup calls it. Returns how many it closed. */
export async function closeExpiredGroups(now: Date, limitRows: number): Promise<number> {
  const db = await getDb();
  const due = await db.select({ id: groupOrders.id, hostId: groupOrders.hostId }).from(groupOrders).where(and(eq(groupOrders.status, "open"), sql`${groupOrders.expiresAt} <= ${now}`)).limit(limitRows);
  for (const { id, hostId } of due) {
    await db.transaction(async (tx) => {
      await lockCart(tx, hostId);
      const state = await readGroupState(tx, id);
      if (state?.group.status === "open") await endGroup(tx, state, "expired");
    });
  }
  return due.length;
}
