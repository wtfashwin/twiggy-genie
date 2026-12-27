import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { CITIES } from "@/core/constants";
import { getConfig } from "@/server/config";
import { getDb, type Db } from "@/server/db/client";
import { groupMembers, groupOrders, profiles } from "@/server/db/schema";
import { updateProfile } from "@/server/services/auth";
import { addToCart, clearCart, swapCartDish, setCartConstraints, updateCartItem, viewCart } from "@/server/services/cart";
import { getCatalogue } from "@/server/services/catalogue";
import {
  addersByDish,
  closeExpiredGroups,
  currentGroup,
  groupScopeOf,
  groupViewOf,
  joinGroup,
  leaveGroup,
  openGroupState,
  readGroupState,
  shareGroup,
  startGroup,
} from "@/server/services/groups";
import { createEvalUser, normalizeProfile } from "@/server/services/users";

import { setupDb } from "./helpers";

const [city] = CITIES;
let db: Db;
beforeAll(async () => {
  await setupDb();
  db = await getDb();
});
afterEach(() => vi.restoreAllMocks());

const newUser = async (profile: { diet?: string; allergens?: string[]; city?: string } = {}) => (await createEvalUser(normalizeProfile({ diet: "nonveg", city, ...profile }))).userId;

async function menuIn(city: string) {
  const cat = await getCatalogue();
  const restaurant = [...cat.restaurants.values()].filter((r) => r.city === city && r.isOpen).sort((a, b) => a.id.localeCompare(b.id)).find((r) => (cat.dishesByRestaurant.get(r.id) ?? []).length >= 3)!;
  const dishes = [...cat.dishesByRestaurant.get(restaurant.id)!].sort((a, b) => a.priceInr - b.priceInr || a.id.localeCompare(b.id));
  return { restaurant, dishes, cat };
}

/** A host with an empty cart, a friend who joined, and the group's link token. */
async function groupOfTwo() {
  const host = await newUser();
  const friend = await newUser();
  const { token } = await startGroup(host);
  await joinGroup(friend, token);
  return { host, friend, token };
}

describe("a group whose friend added the only dishes", () => {
  it("empties the host's cart, restaurant included, when the host closes the group", async () => {
    const { dishes } = await menuIn(city);
    const { host, friend } = await groupOfTwo();
    await addToCart(friend, { dishId: dishes[0]!.id, quantity: 1 });
    expect((await viewCart(host)).items).toHaveLength(1);
    await leaveGroup(host);
    const after = await viewCart(host);
    expect(after.items).toEqual([]);
    expect(after.restaurant).toBeUndefined();
  });

  it("clears the shared cart's restaurant when the friend removes their last dish", async () => {
    const { dishes } = await menuIn(city);
    const { host, friend } = await groupOfTwo();
    await addToCart(friend, { dishId: dishes[0]!.id, quantity: 1 });
    await updateCartItem(friend, { dishId: dishes[0]!.id, quantity: 0 });
    const view = await viewCart(host);
    expect(view.items).toEqual([]);
    expect(view.restaurant).toBeUndefined();
  });

  it("clears the shared cart's restaurant when the friend empties their share", async () => {
    const { dishes } = await menuIn(city);
    const { host, friend } = await groupOfTwo();
    await addToCart(friend, { dishId: dishes[0]!.id, quantity: 1 });
    await clearCart(friend);
    const view = await viewCart(host);
    expect(view.items).toEqual([]);
    expect(view.restaurant).toBeUndefined();
  });

  it("clears the shared cart's restaurant when the friend leaves the group", async () => {
    const { dishes } = await menuIn(city);
    const { host, friend } = await groupOfTwo();
    await addToCart(friend, { dishId: dishes[0]!.id, quantity: 1 });
    await leaveGroup(friend);
    const view = await viewCart(host);
    expect(view.items).toEqual([]);
    expect(view.restaurant).toBeUndefined();
  });

  it("keeps the restaurant while the host still has a dish of their own", async () => {
    const { dishes } = await menuIn(city);
    const { host, friend } = await groupOfTwo();
    await addToCart(host, { dishId: dishes[0]!.id, quantity: 1 });
    await addToCart(friend, { dishId: dishes[1]!.id, quantity: 1 });
    await clearCart(friend);
    expect((await viewCart(host)).restaurant?.restaurant_id).toBe(dishes[0]!.restaurantId);
  });
});

describe("what a friend may add to the host's order", () => {
  it("is refused with the host's address named when the restaurant does not deliver there", async () => {
    const cat = await getCatalogue();
    const { host, friend } = await groupOfTwo();
    expect(host).not.toBe(friend);
    const faraway = [...cat.restaurants.values()].find((r) => r.city !== city && r.isOpen && (cat.dishesByRestaurant.get(r.id) ?? []).length > 0)!;
    const error = await addToCart(friend, { dishId: cat.dishesByRestaurant.get(faraway.id)![0]!.id, quantity: 1 }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "OUT_OF_DELIVERY_AREA" });
    expect((error as Error).message).toMatch(/host/);
  });

  it("is refused without the host's numbers when it would break the host's time limit", async () => {
    const { dishes } = await menuIn(city);
    const { host, friend } = await groupOfTwo();
    const limit = 1;
    await setCartConstraints(host, { maxEtaMinutes: limit });
    const error = await addToCart(friend, { dishId: dishes[0]!.id, quantity: 1 }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "CONSTRAINT_VIOLATION" });
    expect(error).not.toHaveProperty("details.max_eta_minutes");
    expect((error as Error).message).toMatch(/host/);
  });

  it("is flagged on the friend's own view when it stops suiting the friend after they added it", async () => {
    const { dishes } = await menuIn(city);
    const withAllergen = dishes.find((d) => d.allergens.length > 0)!;
    const { friend } = await groupOfTwo();
    await addToCart(friend, { dishId: withAllergen.id, quantity: 1 });
    expect((await viewCart(friend)).notes.some((n) => n.includes(withAllergen.name))).toBe(false);
    await updateProfile(friend, { allergens: [...withAllergen.allergens] });
    const notes = (await viewCart(friend)).notes;
    expect(notes.some((n) => n.includes(withAllergen.name) && /no longer suitable/.test(n))).toBe(true);
  });
});

describe("group state that no longer agrees with itself", () => {
  it("has no state for a group that does not exist", async () => {
    expect(await readGroupState(db, `grp-${randomUUID()}`)).toBeUndefined();
  });

  it("calls a contributor who left 'Former member', gives a stranger the member role, and credits nothing to them in the adders", async () => {
    const { dishes, cat } = await menuIn(city);
    const { host, friend } = await groupOfTwo();
    await addToCart(friend, { dishId: dishes[0]!.id, quantity: 1 });
    const route = (await currentGroup(host))!;
    const state = (await readGroupState(db, route.group_id))!;
    const withoutFriend = { ...state, members: state.members.filter((m) => m.userId === host) };
    const view = groupViewOf(withoutFriend, cat, randomUUID());
    expect(view.role).toBe("member");
    expect(view.items[0]!.added_by.map((a) => a.name)).toEqual(["Former member"]);
    expect(addersByDish(withoutFriend, { diet: "nonveg", allergens: [], untracked: [] }).size).toBe(0);
  });

  it("refuses a read of the group for someone who is not in it, or after it ended", async () => {
    const { cat } = await menuIn(city);
    const { host, friend } = await groupOfTwo();
    const group = (await currentGroup(host))!;
    const stranger = await newUser();
    const route = { groupId: group.group_id, hostId: host, role: "host" as const };
    const safety = { diet: "nonveg" as const, allergens: [], untracked: [] };
    await expect(groupScopeOf(db, cat, route, stranger, safety)).rejects.toMatchObject({ code: "GROUP_CLOSED" });
    await expect(db.transaction((tx) => openGroupState(tx, group.group_id, stranger))).rejects.toMatchObject({ code: "GROUP_CLOSED" });
    await leaveGroup(host);
    await expect(db.transaction((tx) => openGroupState(tx, group.group_id, friend))).rejects.toMatchObject({ code: "GROUP_CLOSED" });
    await expect(db.transaction((tx) => openGroupState(tx, `grp-${randomUUID()}`, friend))).rejects.toMatchObject({ code: "GROUP_CLOSED" });
  });

  it("treats a member whose profile has gone as no longer in the group", async () => {
    const { host, friend } = await groupOfTwo();
    await db.delete(profiles).where(eq(profiles.userId, friend));
    expect(await currentGroup(friend)).toBeUndefined();
    await expect(leaveGroup(friend)).resolves.toBeUndefined();
    const stillListed = await db.select().from(groupMembers).where(eq(groupMembers.userId, friend));
    expect(stillListed).toHaveLength(1);
    expect((await currentGroup(host))?.members).toHaveLength(1);
  });
});

describe("the group link", () => {
  it("can be replaced only by someone who runs a group", async () => {
    await expect(shareGroup(await newUser())).rejects.toMatchObject({ code: "GROUP_NOT_FOUND" });
  });
});

describe("two requests that both start or join a group at once", () => {
  const duplicate = () => Object.assign(new Error("duplicate key"), { code: "23505" });

  it.each([
    ["directly", () => duplicate()],
    ["wrapped in another error", () => Object.assign(new Error("query failed"), { cause: duplicate() })],
  ])("answers 'already in a group' when the database refuses a second start, %s", async (_label, makeError) => {
    const host = await newUser();
    vi.spyOn(db, "transaction").mockRejectedValueOnce(makeError());
    await expect(startGroup(host)).rejects.toMatchObject({ code: "ALREADY_IN_GROUP" });
  });

  it("answers 'already in a group' when the database refuses a second join, and passes any other failure on", async () => {
    const host = await newUser();
    const joiner = await newUser();
    const { token } = await startGroup(host);
    const spy = vi.spyOn(db, "transaction");
    spy.mockRejectedValueOnce(duplicate());
    await expect(joinGroup(joiner, token)).rejects.toMatchObject({ code: "ALREADY_IN_GROUP" });
    const failure = new Error("connection lost");
    spy.mockRejectedValueOnce(failure);
    await expect(joinGroup(joiner, token)).rejects.toBe(failure);
  });

  it("passes on a start failure that is not a duplicate", async () => {
    const host = await newUser();
    const failure = new Error("connection lost");
    vi.spyOn(db, "transaction").mockRejectedValueOnce(failure);
    await expect(startGroup(host)).rejects.toBe(failure);
  });
});

describe("swapping a dish while a group is open", () => {
  it("lets the host swap a dish only they added, and refuses once a friend added to the cart", async () => {
    const { dishes } = await menuIn(city);
    const { host, friend } = await groupOfTwo();
    await addToCart(host, { dishId: dishes[0]!.id, quantity: 1 });
    const swapped = await swapCartDish(host, dishes[1]!.id);
    expect(swapped.items.map((i) => i.dish_id)).toEqual([dishes[1]!.id]);
    await addToCart(friend, { dishId: dishes[1]!.id, quantity: 1 });
    await expect(swapCartDish(host, dishes[2]!.id)).rejects.toMatchObject({ code: "SWAP_NEEDS_ONE_DISH" });
  });
});

describe("a group that ends while a request is looking at it", () => {
  /** Runs `ended` just before the next transaction starts, as another request finishing first would. */
  const endedBeforeNextTransaction = (ended: () => Promise<unknown>) => {
    const real = db.transaction.bind(db) as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(db, "transaction").mockImplementationOnce((async (...args: unknown[]) => {
      await ended();
      return real(...args);
    }) as never);
  };

  it("leaves the already-closed group alone when an expired member's request finds it closed under the lock", async () => {
    const { host, friend } = await groupOfTwo();
    const group = (await currentGroup(host))!;
    await db.update(groupOrders).set({ expiresAt: new Date(Date.now() - getConfig().group.linkTtlMinutes * 60_000) }).where(eq(groupOrders.id, group.group_id));
    endedBeforeNextTransaction(() => db.update(groupOrders).set({ status: "closed", closedReason: "host_closed" }).where(eq(groupOrders.id, group.group_id)));
    expect(await currentGroup(friend)).toBeUndefined();
    const [row] = await db.select().from(groupOrders).where(eq(groupOrders.id, group.group_id));
    expect(row!.closedReason).toBe("host_closed");
  });

  it("does not close twice a group the daily cleanup finds already closed under the lock", async () => {
    const { host } = await groupOfTwo();
    const group = (await currentGroup(host))!;
    const past = new Date(Date.now() - getConfig().group.linkTtlMinutes * 60_000);
    await db.update(groupOrders).set({ expiresAt: past }).where(eq(groupOrders.id, group.group_id));
    endedBeforeNextTransaction(() => db.update(groupOrders).set({ status: "closed", closedReason: "host_closed" }).where(eq(groupOrders.id, group.group_id)));
    await closeExpiredGroups(new Date(), 100);
    const [row] = await db.select().from(groupOrders).where(eq(groupOrders.id, group.group_id));
    expect(row!.closedReason).toBe("host_closed");
  });
});
