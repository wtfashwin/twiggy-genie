import { beforeAll, describe, expect, it, vi } from "vitest";

import { expectGroupInvariant, person, pickMenu, type Menu, type Person } from "./group-helpers";
import { expectOk, setupDb } from "./helpers";

// The cart route is resolved before the cart lock, so a group can open in between. Resolving to "no group"
// every time plays that race: the write must still find, under the lock, the group the caller now hosts.
vi.mock("@/server/services/groups", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/services/groups")>()),
  resolveCartOwner: async () => undefined,
}));

let menu: Menu;
let host: Person;

beforeAll(async () => {
  await setupDb();
  menu = await pickMenu();
  host = await person("Hema", { diet: "veg" });
});

describe("group order started while a cart write is on its way", () => {
  it("records the host's dish as the host's share, so the cart and the shares agree", async () => {
    await expectOk(host.mcp, "start_group_order");
    await expectOk(host.mcp, "add_to_cart", { dish_id: menu.plain[0], quantity: 2 });
    await expectOk(host.mcp, "update_cart_item", { dish_id: menu.plain[0], quantity: 3 });
    await expectGroupInvariant(host);
    await expectOk(host.mcp, "clear_cart");
    await expectGroupInvariant(host);
  });
});
