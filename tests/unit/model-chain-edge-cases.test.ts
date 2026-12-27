import { APICallError, generateText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chainModels, DAILY_LIMIT_FALLBACK_SECONDS, defaultModelId, PROVIDERS, resolveChain, resolveModel, type ResolvedModel } from "@/server/agent/models";

type Streamer = { doStream(options: { prompt: unknown[]; abortSignal?: AbortSignal }): Promise<{ stream: ReadableStream<unknown> }> };
const streamerOf = (chain: ResolvedModel) => chain.model as unknown as Streamer;
const prompt = [{ role: "user", content: [{ type: "text", text: "hi" }] }];

let seq = 0;
const slotOf = (model: MockLanguageModelV4): ResolvedModel => ({ id: `mock:edge-${++seq}`, provider: "groq", model });
const limit = (retryAfter: string, message = "per day") =>
  new APICallError({ message, url: "https://x.test", requestBodyValues: {}, statusCode: 429, responseHeaders: { "retry-after": retryAfter }, isRetryable: true });

describe("a stream that closes before it shows anything", () => {
  it("ends cleanly with no output instead of hanging or failing", async () => {
    const model = new MockLanguageModelV4({ doStream: async () => ({ stream: new ReadableStream({ start: (c) => c.close() }) }) });
    const chain = chainModels([slotOf(model)]);
    const { stream } = await streamerOf(chain).doStream({ prompt });
    const parts: unknown[] = [];
    const reader = stream.getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) parts.push(r.value);
    expect(parts).toEqual([]);
  });

  it("passes a consumer's cancel on to the provider stream", async () => {
    const cancelled: unknown[] = [];
    const reason = new Error("consumer left");
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream({
          start: (c) => c.enqueue({ type: "text-delta", id: "t", delta: "x" }),
          cancel: (r) => void cancelled.push(r),
        }),
      }),
    });
    const { stream } = await streamerOf(chainModels([slotOf(model)])).doStream({ prompt });
    const reader = stream.getReader();
    await reader.read();
    await reader.cancel(reason);
    expect(cancelled).toEqual([reason]);
  });
});

describe("waiting for a cooldown", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
  afterEach(() => vi.useRealTimers());

  it("gives up at once when the turn was aborted while the model was being rate limited", async () => {
    const controller = new AbortController();
    let calls = 0;
    const model = new MockLanguageModelV4({
      doStream: async () => {
        calls++;
        controller.abort(new Error("turn over"));
        throw limit("20", "tokens per minute");
      },
    });
    const chain = chainModels([slotOf(model)]);
    const reason = (await streamerOf(chain).doStream({ prompt, abortSignal: controller.signal }).catch((e: unknown) => e)) as Error;
    expect(reason.message).toBe("turn over");
    expect(calls).toBe(1);
  });

  it("tells the listener about one cooldown once, even when the timer fires a little before the cooldown ends", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const waitSeconds = 10;
    let calls = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        if (++calls === 1) throw limit(String(waitSeconds), "tokens per minute");
        return { content: [{ type: "text", text: "back" }], finishReason: { unified: "stop", raw: undefined }, usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }, warnings: [] };
      },
    });
    const chain = chainModels([slotOf(model)]);
    const heard: number[] = [];
    chain.chain!.onWait((seconds) => heard.push(seconds));
    const result = generateText({ model: chain.model, prompt: "hi", maxRetries: 0 });
    await vi.advanceTimersByTimeAsync(0);
    const early = 10;
    now += waitSeconds * 1000 - early;
    await vi.advanceTimersByTimeAsync(waitSeconds * 1000);
    now += early;
    await vi.advanceTimersByTimeAsync(early * 2);
    expect((await result).text).toBe("back");
    expect(heard).toEqual([waitSeconds]);
    expect(calls).toBe(2);
  });

  it("falls back to the default retry time when a quota ends while the chain was deciding", async () => {
    const model = new MockLanguageModelV4({ doGenerate: async () => { throw limit("61"); } });
    const chain = chainModels([slotOf(model)]);
    const start = Date.now();
    let ticks = 0;
    const step = 31_000;
    vi.spyOn(Date, "now").mockImplementation(() => start + step * ticks++);
    const error = await generateText({ model: chain.model, prompt: "hi", maxRetries: 0 }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "LLM_QUOTA_EXHAUSTED", details: { retry_after_seconds: DAILY_LIMIT_FALLBACK_SECONDS } });
    vi.restoreAllMocks();
  });
});

describe("resolving models by provider", () => {
  const envs = ["MODEL_ID", ...["OPENROUTER", "GROQ", "ANTHROPIC", "OPENAI"].map((p) => `${p}_API_KEY`), "GOOGLE_GENERATIVE_AI_API_KEY"];
  beforeEach(() => envs.forEach((k) => vi.stubEnv(k, "")));
  afterEach(() => vi.unstubAllEnvs());

  const nativeProviders = PROVIDERS.slice(0, 5);

  it.each(nativeProviders)("%s without its key says which setting to add, and works once it is set", async (provider) => {
    const name = "some-model";
    const refusal = await resolveModel(`${provider}:${name}`).catch((e: unknown) => e);
    const hint = (refusal as { hint?: string }).hint ?? "";
    expect(refusal).toMatchObject({ code: "LLM_UNAVAILABLE" });
    const env = /^Set ([A-Z_]+)\.$/.exec(hint)?.[1];
    expect(env).toBe(envs.find((k) => k.startsWith(provider.toUpperCase())));
    vi.stubEnv(env!, "k-test");
    const resolved = await resolveModel(`${provider}:${name}`);
    expect(resolved).toMatchObject({ id: `${provider}:${name}`, provider });
    expect((resolved.model as { modelId: string }).modelId).toBe(name);
  });

  it.each(["nonsense", ":model", "groq:", "unknown-provider:model"])("refuses the malformed or unknown model id %s", async (id) => {
    await expect(resolveModel(id)).rejects.toThrow(id);
  });

  it("gives a pinned model no fallbacks and an unpinned chain the configured default", async () => {
    vi.stubEnv("GROQ_API_KEY", "k");
    const pinned = await resolveChain("groq:pinned-model");
    expect(pinned.id).toBe("groq:pinned-model");
    const unpinned = await resolveChain();
    expect(unpinned.id).toBe(defaultModelId());
  });
});
