import { beforeAll, describe, expect, it } from "vitest";

import { appFetch, connect, expectOk, mintToken, setupDb } from "./helpers";

beforeAll(async () => {
  await setupDb();
});

const post = (token: string, body: string) =>
  appFetch("http://twiggy.test/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body,
  });

// Portable schemas (docs/SPIKE.md decision 2) and gpt-oss on Groq, which sends null for unused optional fields.
describe("null for an optional tool argument means not given", () => {
  it("advertises no null in any input schema", async () => {
    const client = await connect(await mintToken({ diet: "veg", allergens: [], city: "Bengaluru" }));
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(0);
    for (const t of tools) expect(JSON.stringify(t.inputSchema), t.name).not.toContain('"null"');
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

  it("drops nulls in every call of a batch", async () => {
    const token = await mintToken({ diet: "veg", allergens: [], city: "Bengaluru" });
    const call = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "search_restaurants", arguments: { query: "paneer", max_spice: null } } });
    const res = await post(token, JSON.stringify([call(1), call(2)]));
    // The reply is an event stream: one `data:` line per answer.
    const replies = (await res.text()).split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)) as { result: { isError?: boolean } });
    expect(replies).toHaveLength(2);
    for (const r of replies) expect(r.result.isError).toBeUndefined();
  });

  it("still rejects null for a required field", async () => {
    const client = await connect(await mintToken({ diet: "nonveg", allergens: [], city: "Bengaluru" }));
    const res = await client.callTool({ name: "get_menu", arguments: { restaurant_id: null } });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain("Input validation error");
  });

  it("leaves a body that is not JSON to the SDK, which answers with its parse error", async () => {
    const res = await post(await mintToken({ diet: "veg", allergens: [], city: "Bengaluru" }), "{not json");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: number } }).error.code).toBe(-32700);
  });
});
