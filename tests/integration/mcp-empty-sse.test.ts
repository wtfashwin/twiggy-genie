import { beforeAll, describe, expect, it, vi } from "vitest";

import { appFetch, mintToken, setupDb } from "./helpers";

// Pretend the SDK's SSE reply held no JSON-RPC response, to see what a JSON-only client gets.
vi.mock("@/server/mcp/sse", () => ({ sseResponses: () => [] }));

let token: string;
beforeAll(async () => {
  await setupDb();
  token = await mintToken({ diet: "veg", allergens: [], city: "Bengaluru" });
});

describe("POST /mcp for a client that cannot read SSE", () => {
  it("gets a JSON-RPC error, not an empty 200, when the reply holds no response", async () => {
    const res = await appFetch("http://twiggy.test/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
    });
    const text = await res.text();
    expect(text).not.toBe("");
    expect(res.status).toBe(500);
    expect(JSON.parse(text)).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32603 } });
  });
});
