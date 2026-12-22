import { afterEach, describe, expect, it, vi } from "vitest";

import { api, ApiError } from "@/components/api";

/** A 200 reply whose body breaks off halfway, as when the cart poll is cancelled mid-read. */
const cutOff = () => {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode('{"items":'));
      c.error(new DOMException("The operation was aborted.", "AbortError"));
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
};

afterEach(() => vi.unstubAllGlobals());

describe("api()", () => {
  it("rejects a success reply whose body cannot be read, instead of returning {}", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => cutOff()));
    await expect(api("/api/cart")).rejects.toThrow();
  });

  it("still turns an error reply without a JSON body into an ApiError with the status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("upstream down", { status: 502 })));
    const err = await api("/api/cart").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 502, message: "Request failed (502)" });
  });

  it("returns the parsed body of a normal success reply", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [] })));
    await expect(api("/api/cart")).resolves.toEqual({ items: [] });
  });
});
