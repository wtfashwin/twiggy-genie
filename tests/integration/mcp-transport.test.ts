import { beforeAll, describe, expect, it } from "vitest";

import { appFetch, connect, mintToken, setupDb } from "./helpers";

let token: string;

beforeAll(async () => {
  await setupDb();
  token = await mintToken({ diet: "veg", allergens: [], city: "Bengaluru" });
});

const LIST = { jsonrpc: "2.0", id: 7, method: "tools/list" };

function post(body: unknown, accept?: string, auth: string | null = `Bearer ${token}`): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (accept !== undefined) headers.accept = accept;
  if (auth) headers.authorization = auth;
  return appFetch("http://twiggy.test/mcp", { method: "POST", headers, body: JSON.stringify(body) });
}

/** The JSON-RPC message inside an SSE body. */
function sseMessages(text: string): Array<Record<string, unknown>> {
  return text
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => JSON.parse(l.slice(5)) as Record<string, unknown>);
}

describe("POST /mcp Accept negotiation", () => {
  it("answers one plain JSON body when Accept lacks text/event-stream", async () => {
    const sdk = await (await connect(token)).listTools();
    for (const accept of ["application/json", "*/*", undefined]) {
      const res = await post(LIST, accept);
      expect(res.status, String(accept)).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      const body = (await res.json()) as { id: number; result: { tools: unknown[] } };
      expect(body.id).toBe(7);
      expect(body.result.tools.length).toBe(sdk.tools.length);
    }
  });

  it("keeps SSE when the client allows it", async () => {
    for (const accept of ["text/event-stream", "application/json, text/event-stream"]) {
      const res = await post(LIST, accept);
      expect(res.status, accept).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      const messages = sseMessages(await res.text());
      expect(messages.at(-1)).toMatchObject({ id: 7 });
    }
  });

  it("answers a batch of one with an array, and a single request with one object", async () => {
    const batch = await post([LIST], "application/json");
    expect(batch.status).toBe(200);
    const body = (await batch.json()) as Array<{ id: number }>;
    expect(Array.isArray(body)).toBe(true);
    expect(body).toHaveLength(1);
    expect(body[0]!.id).toBe(7);
    const single = (await (await post(LIST, "application/json")).json()) as unknown;
    expect(Array.isArray(single)).toBe(false);
  });

  it("answers a notification with 202", async () => {
    const res = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, "application/json");
    expect(res.status).toBe(202);
  });

  it("passes an error status through", async () => {
    const res = await appFetch("http://twiggy.test/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${token}` },
      body: "{not json",
    });
    expect(res.status).toBe(400);
  });

  it("keeps the 401 and 413 answers", async () => {
    const noAuth = await post(LIST, "application/json", null);
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers.get("www-authenticate")).toBe('Bearer realm="twiggy"');
    const big = await appFetch("http://twiggy.test/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${token}`, "content-length": String(2 * 1024 * 1024) },
      body: "{}",
    });
    expect(big.status).toBe(413);
  });
});

describe("other methods", () => {
  it("answers GET and DELETE with 405 and Allow: POST", async () => {
    for (const method of ["GET", "DELETE"]) {
      const res = await appFetch("http://twiggy.test/mcp", { method, headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" } });
      expect(res.status, method).toBe(405);
      expect(res.headers.get("allow"), method).toBe("POST");
    }
  });

  it("answers an OPTIONS preflight with 204 and the CORS headers", async () => {
    const res = await appFetch("http://twiggy.test/mcp", { method: "OPTIONS" });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-methods")).toContain("POST");
    expect(res.headers.get("access-control-allow-headers")).toContain("authorization");
  });
});

describe("initialize result", () => {
  it("does not advertise tools.listChanged", async () => {
    const res = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }, "application/json");
    const body = (await res.json()) as { result: { capabilities: { tools?: { listChanged?: boolean } } } };
    expect(body.result.capabilities.tools?.listChanged ?? false).toBe(false);
  });
});
