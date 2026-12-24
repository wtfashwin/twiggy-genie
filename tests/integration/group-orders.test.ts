import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import type { CartView, GroupView } from "@/core/schemas";
import { getDb } from "@/server/db/client";
import { groupMembers, groupOrders } from "@/server/db/schema";
import { sha256Hex } from "@/server/ids";

import { codeOf, expectGroupInvariant, person, pickMenu, rest, userId, type Menu, type Person } from "./group-helpers";
import { call, expectError, expectOk, setupDb } from "./helpers";

interface Started {
  group: GroupView;
  share_url: string;
  message_for_user: string;
}

let menu: Menu;
let host: Person;
let asha: Person;
let ravi: Person;

/** The host starts a group and the given friends join, by link. Returns the link. */
async function openGroup(friends: Person[] = [], options: Record<string, unknown> = {}): Promise<string> {
  const started = await expectOk<Started>(host.mcp, "start_group_order", options);
  for (const friend of friends) await expectOk(friend.mcp, "join_group_order", { code: started.share_url });
  return started.share_url;
}

/** Closes the host's group (if any) and empties every cart used in these tests. */
async function reset(...people: Person[]): Promise<void> {
  for (const p of [host, asha, ravi, ...people]) {
    await call(p.mcp, "leave_group_order");
    await expectOk(p.mcp, "clear_cart");
  }
}

beforeAll(async () => {
  process.env.TRUST_PROXY = "1";
  await setupDb();
  menu = await pickMenu();
  host = await person("Hema", { diet: "nonveg" });
  asha = await person("Asha", { diet: "nonveg" });
  ravi = await person("Ravi", { diet: "nonveg" });
});

describe("group order link", () => {
  it("is returned once as a grp_ link, stored only as a hash, and a second start is refused", async () => {
    await reset();
    await expectOk(host.mcp, "add_to_cart", { dish_id: menu.plain[0] });
    const started = await expectOk<Started>(host.mcp, "start_group_order");
    expect(started.share_url).toMatch(/^http:\/\/twiggy\.test\/group\/grp_[A-Za-z0-9_-]{43}$/);
    expect(started.message_for_user).toContain(started.share_url);
    expect(started.group.role).toBe("host");

    const db = await getDb();
    const token = codeOf(started.share_url);
    const [row] = await db.select().from(groupOrders).where(eq(groupOrders.hostId, await userId(host)));
    expect(row!.tokenHash).toBe(sha256Hex(token));
    expect(JSON.stringify(row)).not.toContain(token);

    const again = await expectError(host.mcp, "start_group_order");
    expect(again.code).toBe("ALREADY_IN_GROUP");
    // The link cannot be read back: the group view never carries it.
    expect(JSON.stringify(await expectOk(host.mcp, "get_group_order"))).not.toContain(token);
    await reset();
  });

  it("lets a friend join by link or code; a stranger and a bad code get the same refusal", async () => {
    await reset();
    await expectOk(host.mcp, "add_to_cart", { dish_id: menu.plain[0] });
    const link = await openGroup();
    const joined = await expectOk<{ group: GroupView }>(asha.mcp, "join_group_order", { code: codeOf(link) });
    expect(joined.group.role).toBe("member");
    expect(joined.group.members.map((m) => [m.name, m.role, m.is_you])).toEqual([["Hema", "host", false], ["Asha", "member", true]]);

    await expectOk(asha.mcp, "add_to_cart", { dish_id: menu.plain[1] });
    const seen = await expectOk<{ group: GroupView }>(host.mcp, "get_group_order");
    expect(seen.group.members).toEqual([
      { name: "Hema", role: "host", item_count: 1, is_you: true },
      { name: "Asha", role: "member", item_count: 1, is_you: false },
    ]);
    expect(seen.group.items.map((i) => [i.dish_id, i.added_by])).toEqual([
      [menu.plain[0], [{ name: "Hema", qty: 1 }]],
      [menu.plain[1], [{ name: "Asha", qty: 1 }]],
    ]);

    const stranger = await expectError(ravi.mcp, "get_group_order");
    const badCode = await expectError(ravi.mcp, "join_group_order", { code: `grp_${"A".repeat(43)}` });
    const garbage = await expectError(ravi.mcp, "join_group_order", { code: "not a link" });
    expect(stranger.code).toBe("GROUP_NOT_FOUND");
    expect(badCode).toEqual(stranger);
    expect(garbage).toEqual(stranger);
    const viaRest = await rest(ravi, "/api/groups/join", "POST", { code: `grp_${"B".repeat(43)}` });
    expect(viaRest.status).toBe(404);
    expect(viaRest.body).toEqual({ error: stranger });
    await reset();
  });

  it("puts a friend's dish in the host's cart, shows who added it, and moves the version", async () => {
    await reset();
    await expectOk(host.mcp, "add_to_cart", { dish_id: menu.plain[0] });
    await openGroup([asha]);
    const before = await expectOk<CartView>(host.mcp, "view_cart");
    const added = await expectOk<CartView>(asha.mcp, "add_to_cart", { dish_id: menu.plain[1], quantity: 2 });
    expect(added.group?.role).toBe("member");

    const after = await expectOk<CartView>(host.mcp, "view_cart");
    expect(after.version).toBeGreaterThan(before.version);
    expect(after.items.map((i) => [i.dish_id, i.qty, i.added_by])).toEqual([
      [menu.plain[0], 1, [{ name: "Hema", qty: 1 }]],
      [menu.plain[1], 2, [{ name: "Asha", qty: 2 }]],
    ]);
    // The friend sees the same shared cart, not their own empty one.
    const shared = await expectOk<CartView>(asha.mcp, "view_cart");
    expect(shared.items.map((i) => i.dish_id)).toEqual([menu.plain[0], menu.plain[1]]);
    expect(shared.total_inr).toBe(after.total_inr);
    await expectGroupInvariant(host);
    await reset();
  });
});

describe("group order membership", () => {
  it("fills at the member cap, refuses a user already in a group, and seats a double join once", async () => {
    await reset();
    const friends = await Promise.all(["Fay", "Gita", "Hari", "Indu", "Jai", "Kiran"].map((n) => person(n, { diet: "nonveg" })));
    const link = await openGroup(friends.slice(0, 5));
    const seventh = await expectError(friends[5]!.mcp, "join_group_order", { code: link });
    expect(seventh.code).toBe("GROUP_FULL");

    expect((await expectError(friends[0]!.mcp, "join_group_order", { code: link })).code).toBe("ALREADY_IN_GROUP");
    expect((await expectError(host.mcp, "join_group_order", { code: link })).code).toBe("ALREADY_IN_GROUP");
    // A user in another group cannot join this one, and a host cannot start a second.
    await expectOk(ravi.mcp, "start_group_order");
    expect((await expectError(ravi.mcp, "join_group_order", { code: link })).code).toBe("ALREADY_IN_GROUP");
    await reset();

    const smaller = await openGroup([], { max_members: 3 });
    const [one, two] = await Promise.all([call(asha.mcp, "join_group_order", { code: smaller }), call(asha.mcp, "join_group_order", { code: smaller })]);
    expect([one.ok, two.ok].sort()).toEqual([false, true]);
    const db = await getDb();
    expect(await db.select().from(groupMembers).where(eq(groupMembers.userId, await userId(asha)))).toHaveLength(1);
    await reset();
  });
});

describe("what a friend may add", () => {
  it("refuses a dish that breaks the friend's diet or allergens, and leaves the cart and version as they were", async () => {
    await reset();
    const vegan = await person("Vera", { diet: "veg" });
    const nutty = await person("Nita", { diet: "nonveg", allergens: ["peanut"] });
    await expectOk(host.mcp, "add_to_cart", { dish_id: menu.plain[0] });
    await openGroup([vegan, nutty]);
    const before = await expectOk<CartView>(host.mcp, "view_cart");

    const diet = await expectError(vegan.mcp, "add_to_cart", { dish_id: menu.nonveg[0] });
    expect(diet.code).toBe("DIET_CONFLICT");
    expect((diet.safe_alternatives as unknown[]).length).toBeGreaterThan(0);
    const allergen = await expectError(nutty.mcp, "add_to_cart", { dish_id: menu.peanut[0] });
    expect(allergen.code).toBe("ALLERGEN_CONFLICT");

    expect(await expectOk<CartView>(host.mcp, "view_cart")).toEqual(before);
    await expectGroupInvariant(host);
    await reset(vegan, nutty);
  });

  it("holds one restaurant: a friend cannot add from another or replace the cart, the host can", async () => {
    await reset();
    await expectOk(host.mcp, "add_to_cart", { dish_id: menu.plain[0] });
    await openGroup([asha]);
    await expectOk(asha.mcp, "add_to_cart", { dish_id: menu.plain[1] });

    expect((await expectError(asha.mcp, "add_to_cart", { dish_id: menu.elsewhere })).code).toBe("CART_RESTAURANT_CONFLICT");
    expect((await expectError(asha.mcp, "add_to_cart", { dish_id: menu.elsewhere, replace_cart: true })).code).toBe("CART_RESTAURANT_CONFLICT");
    expect((await expectOk<CartView>(host.mcp, "view_cart")).items).toHaveLength(2);

    const before = (await expectOk<CartView>(host.mcp, "view_cart")).version;
    const replaced = await expectOk<CartView>(host.mcp, "add_to_cart", { dish_id: menu.elsewhere, replace_cart: true });
    expect(replaced.items.map((i) => [i.dish_id, i.added_by?.map((a) => a.name)])).toEqual([[menu.elsewhere, ["Hema"]]]);
    expect(replaced.version).toBeGreaterThan(before);
    expect((await expectOk<{ group: GroupView }>(asha.mcp, "get_group_order")).group.members.map((m) => m.item_count)).toEqual([1, 0]);
    await expectGroupInvariant(host);
    await reset();
  });

  it("counts the quantity limit across everyone: 30 and 21 of one dish is over 50", async () => {
    await reset();
    await expectOk(host.mcp, "add_to_cart", { dish_id: menu.plain[0] });
    await openGroup([asha, ravi]);
    await expectOk(asha.mcp, "add_to_cart", { dish_id: menu.plain[1], quantity: 30 });
    const over = await expectError(ravi.mcp, "add_to_cart", { dish_id: menu.plain[1], quantity: 21 });
    expect(over.code).toBe("QUANTITY_LIMIT");
    await expectOk(ravi.mcp, "add_to_cart", { dish_id: menu.plain[1], quantity: 20 });
    // Raising one's own share counts the others' too.
    expect((await expectError(ravi.mcp, "update_cart_item", { dish_id: menu.plain[1], quantity: 21 })).code).toBe("QUANTITY_LIMIT");
    await expectGroupInvariant(host);
    await reset();
  });

  it("changes only a person's own share with update_cart_item", async () => {
    await reset();
    await expectOk(host.mcp, "add_to_cart", { dish_id: menu.plain[0] });
    await openGroup([asha]);
    await expectOk(asha.mcp, "add_to_cart", { dish_id: menu.plain[1], quantity: 3 });
    // The host's dish is not Asha's to change; her own is.
    expect((await expectError(asha.mcp, "update_cart_item", { dish_id: menu.plain[0], quantity: 0 })).code).toBe("NOT_IN_CART");
    expect((await expectError(host.mcp, "update_cart_item", { dish_id: menu.plain[1], quantity: 0 })).code).toBe("NOT_IN_CART");
    const less = await expectOk<CartView>(asha.mcp, "update_cart_item", { dish_id: menu.plain[1], quantity: 1 });
    expect(less.items.map((i) => i.qty)).toEqual([1, 1]);
    const gone = await expectOk<CartView>(asha.mcp, "update_cart_item", { dish_id: menu.plain[1], quantity: 0 });
    expect(gone.items.map((i) => i.dish_id)).toEqual([menu.plain[0]]);
    await expectGroupInvariant(host);
    await reset();
  });

  it("serialises two friends adding the same dish at once", async () => {
    await reset();
    await expectOk(host.mcp, "add_to_cart", { dish_id: menu.plain[0] });
    await openGroup([asha, ravi]);
    await Promise.all([
      expectOk(asha.mcp, "add_to_cart", { dish_id: menu.plain[1], quantity: 2 }),
      expectOk(ravi.mcp, "add_to_cart", { dish_id: menu.plain[1], quantity: 3 }),
    ]);
    const cart = await expectOk<CartView>(host.mcp, "view_cart");
    const line = cart.items.find((i) => i.dish_id === menu.plain[1])!;
    expect(line.qty).toBe(5);
    expect(line.added_by).toEqual([{ name: "Asha", qty: 2 }, { name: "Ravi", qty: 3 }]);
    await expectGroupInvariant(host);
    await reset();
  });
});
