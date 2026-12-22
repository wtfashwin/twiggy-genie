import { beforeAll, describe, expect, it } from "vitest";

import { connect, expectOk, mintToken, setupDb } from "./helpers";

beforeAll(async () => {
  await setupDb();
});

// gpt-oss on Groq fills unused optional fields with null, and Groq checks every tool call
// against the schema the client advertises (it failed the 2026-12-22 eval pilot).
describe("optional tool inputs accept null as not given", () => {
  it("advertises null on optional fields only", async () => {
    const client = await connect(await mintToken({ diet: "veg", allergens: [], city: "Bengaluru" }));
    const { tools } = await client.listTools();
    const search = tools.find((t) => t.name === "search_restaurants")!.inputSchema;
    const props = search.properties as Record<string, { anyOf?: unknown[] }>;
    expect(props.max_spice!.anyOf).toContainEqual({ type: "null" });
    expect(props.exclude_allergens!.anyOf).toContainEqual({ type: "null" });
    const menu = tools.find((t) => t.name === "get_menu")!.inputSchema;
    expect((menu.properties as Record<string, { anyOf?: unknown[] }>).restaurant_id!.anyOf).toBeUndefined();
  });

  it("answers a null-filled call exactly like the same call without those fields", async () => {
    const client = await connect(await mintToken({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" }));
    const plain = await expectOk(client, "search_restaurants", { query: "paneer" });
    const nulls = await expectOk(client, "search_restaurants", {
      query: "paneer",
      cuisine: null,
      veg: null,
      jain: null,
      max_price: null,
      min_rating: null,
      max_eta_minutes: null,
      min_spice: null,
      max_spice: null,
      exclude_allergens: null,
      sort: null,
      limit: null,
    });
    expect(nulls).toEqual(plain);
  });

  it("still rejects null for a required field", async () => {
    const client = await connect(await mintToken({ diet: "nonveg", allergens: [], city: "Bengaluru" }));
    expect((await client.callTool({ name: "get_menu", arguments: { restaurant_id: null } })).isError).toBe(true);
  });
});
