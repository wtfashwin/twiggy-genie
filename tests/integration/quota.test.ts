import { APICallError, readUIMessageStream, simulateReadableStream, type UIMessage, type UIMessageChunk } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { genieTurn } from "@/server/agent/genie";
import { chainModels, requestsLeft, type ResolvedModel } from "@/server/agent/models";
import { resetConfig } from "@/server/config";

import { mintToken, setupDb } from "./helpers";
import { verifyApiToken } from "@/server/services/tokens";

type StreamPart = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer P> ? P : never;

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};
const say = (text: string): StreamPart[] => [
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: text },
  { type: "text-end", id: "t" },
  { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
];
const callTool = (toolName: string): StreamPart[] => [
  { type: "tool-call", toolCallId: `call-${toolName}`, toolName, input: "{}" },
  { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage },
];

const quota429 = (headers: Record<string, string>, message = "Rate limit reached") =>
  new APICallError({ message, url: "https://groq.test", requestBodyValues: {}, statusCode: 429, responseHeaders: headers, isRetryable: true });
const DAILY = quota429({ "retry-after": "7200" }, "Rate limit reached on requests per day (RPD)");

type Step = StreamPart[] | APICallError;

let seq = 0;
/** A model that plays one scripted step per request: a response, or an error thrown before any output. */
function scripted(name: string, steps: Step[], headers?: Record<string, string>) {
  const id = `mock:${name}-${++seq}`;
  const calls: unknown[] = [];
  const model = new MockLanguageModelV4({
    doStream: async (options) => {
      const step = steps[calls.length] ?? say("Done.");
      calls.push(options);
      if (step instanceof APICallError) throw step;
      return { stream: simulateReadableStream({ chunks: step }), response: { headers } };
    },
  });
  return { slot: { id, provider: "groq", model } as ResolvedModel, calls };
}

const user = (text: string): UIMessage => ({ id: `u${++seq}`, role: "user", parts: [{ type: "text", text }] });

async function turn(userId: string, model: ResolvedModel, extra: Partial<Parameters<typeof genieTurn>[0]> = {}) {
  const stream = await genieTurn({ userId, messages: [user("show my cart")], model, ...extra });
  const [forChunks, forMessage] = stream.tee();
  const chunks: UIMessageChunk[] = [];
  const reading = (async () => {
    const reader = forChunks.getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) chunks.push(r.value);
  })();
  let message: UIMessage | undefined;
  for await (const m of readUIMessageStream({ stream: forMessage })) message = m;
  await reading;
  const text = (message?.parts ?? []).flatMap((p) => (p.type === "text" ? [p.text] : [])).join(" ");
  const metadata = message?.metadata as Record<string, unknown>;
  return { chunks, text, metadata };
}

let userId: string;
let token: string;
beforeAll(async () => {
  await setupDb();
  token = await mintToken({ diet: "veg", city: "Bengaluru" });
  userId = (await verifyApiToken(token))!.userId;
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.EVAL_RUNNER_KEY;
  resetConfig();
});

describe("Genie quota", () => {
  it("serves the same request from the fallback after a daily 429, running no tool twice", async () => {
    const primary = scripted("primary", [callTool("clear_cart"), DAILY]);
    const fallback = scripted("fallback", [say("Your cart is empty.")]);
    const { chunks, text, metadata } = await turn(userId, chainModels([primary.slot, fallback.slot]));
    expect(text).toContain("Your cart is empty.");
    expect(primary.calls).toHaveLength(2);
    expect(fallback.calls).toHaveLength(1);
    // The fallback got the second request with the tool result in it, not a repeat of the first.
    expect(JSON.stringify((fallback.calls[0] as { prompt: unknown }).prompt)).toContain("tool-result");
    expect(chunks.filter((c) => c.type === "tool-output-available")).toHaveLength(1);
    expect(metadata).toMatchObject({ modelId: fallback.slot.id, steps: 2 });
    expect(metadata).not.toHaveProperty("errorCode");
  });

  it("moves a per-minute 429 to the next model at once instead of waiting", async () => {
    const primary = scripted("primary", [quota429({ "retry-after": "20" }), say("From the primary.")]);
    const fallback = scripted("fallback", [say("From the fallback.")]);
    const { text, metadata } = await turn(userId, chainModels([primary.slot, fallback.slot]));
    expect(text).toBe("From the fallback.");
    expect(primary.calls).toHaveLength(1);
    expect(fallback.calls).toHaveLength(1);
    expect(metadata).toMatchObject({ modelId: fallback.slot.id, modelsUsed: [fallback.slot.id] });
  });

  it("streams the wait as a transient part when every model is cooling, and keeps it out of the message", async () => {
    const only = scripted("only", [quota429({ "retry-after": "1" }), say("Back.")]);
    const { chunks, text } = await turn(userId, chainModels([only.slot]));
    expect(chunks.filter((c) => c.type === "data-wait")).toEqual([{ type: "data-wait", data: { seconds: 1 }, transient: true }]);
    expect(text).toBe("Back.");
  });

  it("announces a cooldown once, even when the timer fires a few ms before the clock reaches its end", async () => {
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => real(fn, ms !== undefined && ms >= 100 ? ms - 5 : ms)) as typeof setTimeout);
    const only = scripted("early", [quota429({ "retry-after": "1" }), say("Back.")]);
    const { chunks, text } = await turn(userId, chainModels([only.slot]));
    vi.mocked(globalThis.setTimeout).mockRestore();
    expect(chunks.filter((c) => c.type === "data-wait")).toEqual([{ type: "data-wait", data: { seconds: 1 }, transient: true }]);
    expect(text).toBe("Back.");
  });

  it("ends a pinned turn with the quota reply and never tries another model", async () => {
    const pinned = scripted("pinned", [DAILY]);
    const other = scripted("other", [say("Wrong model.")]);
    const { chunks, text, metadata } = await turn(userId, chainModels([pinned.slot]));
    expect(other.calls).toHaveLength(0);
    expect(chunks.some((c) => c.type === "error")).toBe(false);
    expect(text).toMatch(/^Genie's free model quota is used up for now\. Your cart is saved; try again after \d\d:\d\d IST\.$/);
    expect(metadata).toMatchObject({ errorCode: "LLM_QUOTA_EXHAUSTED", modelId: pinned.slot.id });
    expect(metadata.retryAfterSeconds).toBeGreaterThan(7100);
  });

  it("ends the turn mid-way when every model runs out, keeping the tool call already made", async () => {
    const a = scripted("a", [callTool("clear_cart"), DAILY]);
    const b = scripted("b", [DAILY]);
    const { chunks, text, metadata } = await turn(userId, chainModels([a.slot, b.slot]));
    expect(chunks.filter((c) => c.type === "tool-output-available")).toHaveLength(1);
    expect(text).toContain("quota is used up");
    expect(metadata).toMatchObject({ errorCode: "LLM_QUOTA_EXHAUSTED", steps: 1 });
  });

  it("keeps a non-quota error as an error part even when every model is out of quota", async () => {
    const a = scripted("a", [[{ type: "error", error: new Error("boom") }]], { "x-ratelimit-remaining-requests": "0" });
    const { chunks, text } = await turn(userId, chainModels([a.slot]));
    expect(chunks.some((c) => c.type === "error")).toBe(true);
    expect(text).not.toContain("quota is used up");
  });

  it("fails over on a daily 429 worded 'daily' with a short retry-after", async () => {
    const a = scripted("a", [quota429({ "retry-after": "5" }, "Daily limit reached")]);
    const b = scripted("b", [say("Hi.")]);
    const { text } = await turn(userId, chainModels([a.slot, b.slot]));
    expect(text).toBe("Hi.");
    expect(a.calls).toHaveLength(1);
  });

  it("reads requests left from the headers, and skips a model with none left", async () => {
    const a = scripted("a", [say("One.")], { "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "2m30s" });
    const b = scripted("b", [say("Two.")], { "x-ratelimit-remaining-requests": "41" });
    const chain = chainModels([a.slot, b.slot]);
    const first = await turn(userId, chain);
    expect(first.metadata).toMatchObject({ modelId: a.slot.id, requestsLeft: 0 });
    const second = await turn(userId, chain);
    expect(a.calls).toHaveLength(1);
    expect(second.metadata).toMatchObject({ modelId: b.slot.id, requestsLeft: 41 });
    expect(requestsLeft(b.slot.id)).toBe(41);
  });

  it("answers 429 with Retry-After before starting a turn when every model is out", async () => {
    process.env.GROQ_API_KEY = "test-key";
    process.env.MODEL_ID = "groq:test/quota-route";
    process.env.EVAL_RUNNER_KEY = "k".repeat(32);
    resetConfig();
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 429, headers: { "retry-after": "7200" } }));
    vi.stubGlobal("fetch", fetchSpy);
    const { POST } = await import("@/app/api/chat/route");
    const ask = () =>
      POST(
        new Request("http://twiggy.test/api/chat", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-eval-key": "k".repeat(32) },
          body: JSON.stringify({ messages: [user("hi")] }),
        }),
      );
    try {
      // The first turn learns the quota is gone, mid-turn, with one request to the provider.
      const first = await ask();
      expect(first.status).toBe(200);
      expect(await first.text()).toContain("quota is used up");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      // The next turn is refused up front, with no request to the provider.
      const second = await ask();
      expect(second.status).toBe(429);
      expect(Number(second.headers.get("retry-after"))).toBeGreaterThan(7000);
      const { error } = (await second.json()) as { error: { code: string; retry_after_seconds: number } };
      expect(error).toMatchObject({ code: "LLM_QUOTA_EXHAUSTED" });
      expect(error.retry_after_seconds).toBeGreaterThan(7000);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      delete process.env.GROQ_API_KEY;
      delete process.env.MODEL_ID;
    }
  });
});
