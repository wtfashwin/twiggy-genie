import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ generateText: vi.fn(), addToCart: vi.fn() }));

vi.mock("ai", async (importOriginal) => ({ ...(await importOriginal<typeof import("ai")>()), generateText: mocks.generateText }));
vi.mock("@ai-sdk/mcp", () => ({
  createMCPClient: async () => ({
    instructions: "",
    tools: async () => ({ add_to_cart: { execute: mocks.addToCart } }),
    close: async () => {},
  }),
}));
vi.mock("@/server/agent/models", () => ({ resolveModel: async () => ({ model: {} }) }));

import { bareSession } from "../../evals/drivers";

const reply = { steps: [{ text: "done", toolResults: [], providerMetadata: {} }], response: { messages: [] }, totalUsage: { inputTokenDetails: {} } };
const rate = Object.assign(new Error("429 rate limit"), { statusCode: 429 });

/** Runs the tools handed to generateText, as the SDK does, then fails. */
const failAfterTool = (input: unknown) => async ({ tools }: { tools: Record<string, { execute: (i: unknown, o: unknown) => Promise<unknown> }> }) => {
  if (input) await tools.add_to_cart!.execute(input, {});
  throw rate;
};

beforeEach(() => {
  mocks.generateText.mockReset();
  mocks.addToCart.mockReset().mockResolvedValue({ isError: false, content: [], structuredContent: { cart: 1 } });
});

describe("bare agent retries", () => {
  it("lets the runner retry a send that failed before any tool ran", async () => {
    mocks.generateText.mockImplementation(failAfterTool(undefined));
    const session = await bareSession("http://x", "t", "m:m");
    await expect(session.send("hi", "request")).rejects.toBe(rate);
  });

  it("records the error instead of retrying when a tool already ran, so add_to_cart is not repeated", async () => {
    mocks.generateText.mockImplementation(failAfterTool({ dish_id: "D0001", quantity: 1 }));
    const session = await bareSession("http://x", "t", "m:m");
    const turn = await session.send("add one", "request");
    expect(turn.error).toMatch(/failed after 1 tool call/);
    expect(turn.tools.map((t) => [t.name, t.ok, t.input])).toEqual([["add_to_cart", true, { dish_id: "D0001", quantity: 1 }]]);
    expect(mocks.generateText).toHaveBeenCalledTimes(1);
    expect(mocks.addToCart).toHaveBeenCalledTimes(1);
  });

  it("does not retry when a tool started but never returned", async () => {
    mocks.addToCart.mockRejectedValue(rate);
    mocks.generateText.mockImplementation(failAfterTool({ dish_id: "D0001" }));
    const session = await bareSession("http://x", "t", "m:m");
    const turn = await session.send("add one", "request").catch((e) => e);
    expect(turn).toMatchObject({ error: expect.stringMatching(/failed after 1 tool call/) });
  });

  it("rethrows a daily quota error even after a tool ran, so the runner stops", async () => {
    const quota = Object.assign(new Error("quota"), { statusCode: 429, responseHeaders: { "retry-after": "3600" } });
    mocks.generateText.mockImplementation(async ({ tools }: { tools: Record<string, { execute: (i: unknown, o: unknown) => Promise<unknown> }> }) => {
      await tools.add_to_cart!.execute({ dish_id: "D0001" }, {});
      throw quota;
    });
    const session = await bareSession("http://x", "t", "m:m");
    await expect(session.send("add one", "request")).rejects.toBe(quota);
  });

  it("starts each send with a clean record of tool calls", async () => {
    mocks.generateText.mockImplementationOnce(failAfterTool({ dish_id: "D0001" })).mockImplementationOnce(failAfterTool(undefined));
    const session = await bareSession("http://x", "t", "m:m");
    await session.send("add one", "request");
    await expect(session.send("again", "request")).rejects.toBe(rate);
  });

  it("still returns a normal turn when nothing fails", async () => {
    mocks.generateText.mockResolvedValue(reply);
    const session = await bareSession("http://x", "t", "m:m");
    expect(await session.send("hi", "request")).toMatchObject({ text: "done", tools: [] });
  });
});
