import { describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => {} }));
const store = vi.hoisted(() => ({ down: false }));
vi.mock("@/server/services/tokens", () => ({
  verifyApiToken: async () => {
    if (store.down) throw new Error("connection refused");
    return { userId: "u", tokenId: "t" };
  },
}));
vi.mock("@/server/services/telemetry", () => ({ hitRateLimit: async () => ({ allowed: true, retryAfterSeconds: 0 }) }));
vi.mock("@/server/mcp/handler", () => ({
  // Stands in for the SDK transport: reads the whole body.
  serveMcp: async (request: Request) => {
    if (request.headers.has("x-transport-fails")) throw new Error("transport crashed");
    return new Response(String((await request.arrayBuffer()).byteLength));
  },
}));

import { MAX_BODY_BYTES } from "@/server/http";
import { OPTIONS, POST } from "@/app/mcp/route";

describe("/mcp route", () => {
  it("rejects a declared oversize body with 413 before reading it", async () => {
    const res = await POST(new Request("http://x/mcp", { method: "POST", headers: { "content-length": String(MAX_BODY_BYTES + 1) }, body: "{}" }));
    expect(res.status).toBe(413);
    expect((await res.json()).error.code).toBe("PAYLOAD_TOO_LARGE");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("cuts off a chunked body over the cap with 413 and passes a small one through", async () => {
    const stream = (bytes: number) =>
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new Uint8Array(bytes));
          c.close();
        },
      });
    const post = (bytes: number) =>
      POST(new Request("http://x/mcp", { method: "POST", headers: { authorization: "Bearer tw_x" }, body: stream(bytes), duplex: "half" } as RequestInit));
    const big = await post(MAX_BODY_BYTES + 1);
    expect(big.status).toBe(413);
    expect((await big.json()).error.code).toBe("PAYLOAD_TOO_LARGE");
    expect(big.headers.get("access-control-allow-origin")).toBe("*");
    const small = await post(10);
    expect(await small.text()).toBe("10");
  });

  it("serves a request the platform Request constructor cannot copy, as it cannot copy Next's NextRequest", async () => {
    const real = new Request("http://x/mcp", { method: "POST", headers: { authorization: "Bearer tw_x" }, body: "{}" });
    // Request.prototype is in its chain, so new Request(foreign) tries to read its private state and throws, like a NextRequest at run time.
    const foreign = Object.create(Request.prototype, { url: { value: real.url }, method: { value: real.method }, headers: { value: real.headers }, body: { value: real.body }, signal: { value: real.signal } }) as Request;
    const res = await POST(foreign);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("2");
  });

  it("answers 503 with retry-after when the token store is down", async () => {
    store.down = true;
    const res = await POST(new Request("http://x/mcp", { method: "POST", headers: { authorization: "Bearer tw_x" }, body: "{}" })).finally(() => {
      store.down = false;
    });
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("1");
    expect((await res.json()).error.code).toBe("SERVICE_UNAVAILABLE");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("lets a failure that is not an oversize body reach the platform", async () => {
    const failure = POST(new Request("http://x/mcp", { method: "POST", headers: { authorization: "Bearer tw_x", "x-transport-fails": "1" }, body: "{}" }));
    await expect(failure).rejects.toThrow("transport crashed");
  });

  it("exposes retry-after to browsers", () => {
    expect(OPTIONS().headers.get("access-control-expose-headers")).toContain("retry-after");
  });
});
