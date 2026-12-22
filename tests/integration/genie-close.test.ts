import { simulateReadableStream, type UIMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { genieTurn } from "@/server/agent/genie";
import type { ResolvedModel } from "@/server/agent/models";

import { mintToken, setupDb } from "./helpers";
import { verifyApiToken } from "@/server/services/tokens";

const closes = vi.hoisted(() => ({ open: 0 }));
vi.mock("@ai-sdk/mcp", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ai-sdk/mcp")>();
  return {
    ...real,
    createMCPClient: async (...args: Parameters<typeof real.createMCPClient>) => {
      const client = await real.createMCPClient(...args);
      closes.open += 1;
      const close = client.close.bind(client);
      client.close = async () => {
        closes.open -= 1;
        await close();
      };
      return client;
    },
  };
});

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
const finish = { type: "finish" as const, finishReason: { unified: "stop" as const, raw: undefined }, usage };
const modelOf = (doStream: MockLanguageModelV4["doStream"]): ResolvedModel => ({
  id: "mock:close",
  provider: "openrouter",
  model: new MockLanguageModelV4({ doStream }),
});
const hi: UIMessage[] = [{ id: "u", role: "user", parts: [{ type: "text", text: "hi" }] }];

let userId: string;
beforeAll(async () => {
  await setupDb();
  userId = (await verifyApiToken(await mintToken({ diet: "veg", allergens: [], city: "Bengaluru" })))!.userId;
});

const settled = () => vi.waitFor(() => expect(closes.open).toBe(0));

describe("Genie closes its in-process MCP client", () => {
  it("after a finished turn that the consumer drains", async () => {
    const model = modelOf(async () => ({ stream: simulateReadableStream({ chunks: [finish] }) }));
    const reader = (await genieTurn({ userId, messages: hi, model })).getReader();
    while (!(await reader.read()).done);
    await settled();
  });

  it("after a turn whose consumer never reads", async () => {
    const model = modelOf(async () => ({ stream: simulateReadableStream({ chunks: [finish] }) }));
    await genieTurn({ userId, messages: hi, model });
    await settled();
  });

  it("after a model error", async () => {
    const model = modelOf(async () => {
      throw new Error("boom");
    });
    const reader = (await genieTurn({ userId, messages: hi, model })).getReader();
    vi.spyOn(console, "error").mockImplementation(() => {});
    while (!(await reader.read()).done);
    await settled();
  });

  it("after an abort", async () => {
    const abort = new AbortController();
    const model = modelOf(async () => new Promise(() => {}));
    const stream = await genieTurn({ userId, messages: hi, model, abortSignal: abort.signal });
    vi.spyOn(console, "error").mockImplementation(() => {});
    abort.abort();
    const reader = stream.getReader();
    while (!(await reader.read()).done);
    await settled();
  });
});
