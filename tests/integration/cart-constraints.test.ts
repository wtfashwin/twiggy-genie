import { beforeAll, describe, expect, it } from "vitest";

import { connect, expectError, expectOk, mintToken, setupDb } from "./helpers";

beforeAll(async () => {
  await setupDb();
});

const shopper = async () => connect(await mintToken({ city: "Bengaluru", diet: "nonveg", allergens: [] }));

describe("order limits", () => {
  it("still accepts a reset on its own", async () => {
    const client = await shopper();
    await expectOk(client, "set_cart_constraints", { max_total_inr: 300 });
    const done = await expectOk<{ constraints: Record<string, unknown> }>(client, "set_cart_constraints", { reset: true });
    expect(done.constraints).toEqual({});
  });

  it("keeps the stricter diet when a later call names a looser one", async () => {
    const client = await shopper();
    await expectOk(client, "set_cart_constraints", { diet: "veg" });
    const after = await expectOk<{ constraints: { diet?: string } }>(client, "set_cart_constraints", { diet: "eggetarian" });
    expect(after.constraints.diet).toBe("veg");
  });

  it("lets a reset start over with a looser diet", async () => {
    const client = await shopper();
    await expectOk(client, "set_cart_constraints", { diet: "veg" });
    const after = await expectOk<{ constraints: { diet?: string } }>(client, "set_cart_constraints", { diet: "eggetarian", reset: true });
    expect(after.constraints.diet).toBe("eggetarian");
  });
});
