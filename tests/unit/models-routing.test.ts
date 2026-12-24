import { createGroq } from "@ai-sdk/groq";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { APICallError, generateText, simulateReadableStream, streamText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chainModels, type ResolvedModel } from "@/server/agent/models";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};
const say = (text: string) => [
  { type: "text-start" as const, id: "t" },
  { type: "text-delta" as const, id: "t", delta: text },
  { type: "text-end" as const, id: "t" },
  { type: "finish" as const, finishReason: { unified: "stop" as const, raw: undefined }, usage },
];

const limit = (headers: Record<string, string>, message = "Rate limit reached for tokens per minute (TPM)") =>
  new APICallError({ message, url: "https://groq.test", requestBodyValues: {}, statusCode: 429, responseHeaders: headers, isRetryable: true });

let seq = 0;
/** A model that plays one scripted step per request: a response, or an error thrown before any output. */
function scripted(name: string, steps: (string | APICallError)[]) {
  const calls: unknown[] = [];
  const model = new MockLanguageModelV4({
    doStream: async (options) => {
      const step = steps[calls.length] ?? "Done.";
      calls.push(options);
      if (step instanceof APICallError) throw step;
      return { stream: simulateReadableStream({ chunks: say(step), initialDelayInMs: null, chunkDelayInMs: null }) };
    },
  });
  return { slot: { id: `mock:${name}-${++seq}`, provider: "groq", model } as ResolvedModel, calls };
}

const ask = (chain: ResolvedModel, abortSignal?: AbortSignal) => streamText({ model: chain.model, prompt: "hi", abortSignal });

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => vi.useRealTimers());

describe("per-minute 429 routing", () => {
  it("serves a per-minute 429 on A from B at once, with no wait and no SDK retry", async () => {
    const a = scripted("a", [limit({ "retry-after": "40" })]);
    const b = scripted("b", ["From B."]);
    const chain = chainModels([a.slot, b.slot]);
    // Fake timers never advance: a 20-60 s SDK wait or any chain wait would hang this await.
    expect(await ask(chain).text).toBe("From B.");
    expect(a.calls).toHaveLength(1);
    expect(b.calls).toHaveLength(1);
    expect(chain.chain!.served()).toBe(b.slot.id);
  });

  it("keeps the cooling model out of later requests until its cooldown ends", async () => {
    const a = scripted("a", [limit({ "retry-after": "10" }), "A again."]);
    const b = scripted("b", ["B one.", "B two."]);
    const chain = chainModels([a.slot, b.slot]);
    await ask(chain).text;
    expect(await ask(chain).text).toBe("B two.");
    expect(a.calls).toHaveLength(1);
    vi.advanceTimersByTime(10_000);
    expect(await ask(chain).text).toBe("A again.");
  });

  it("names a per-minute limit by message when there is no retry-after", async () => {
    const a = scripted("a", [limit({}, "Rate limit reached: 8000 TPM")]);
    const b = scripted("b", ["From B."]);
    expect(await ask(chainModels([a.slot, b.slot])).text).toBe("From B.");
  });

  it("waits for the earliest cooldown when every model is cooling", async () => {
    const a = scripted("a", [limit({ "retry-after": "30" }), "A back."]);
    const b = scripted("b", [limit({ "retry-after": "12" }), "B back."]);
    const chain = chainModels([a.slot, b.slot]);
    const result = ask(chain).text;
    await vi.advanceTimersByTimeAsync(11_000);
    expect(b.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await result).toBe("B back.");
    expect(a.calls).toHaveLength(1);
    expect(b.calls).toHaveLength(2);
  });

  it("tells its listener the wait in seconds before each sleep, and not when a model is ready", async () => {
    const a = scripted("a", [limit({ "retry-after": "12" }), "A back."]);
    const chain = chainModels([a.slot]);
    const waits: number[] = [];
    chain.chain!.onWait((seconds) => waits.push(seconds));
    const result = ask(chain).text;
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await result).toBe("A back.");
    expect(waits).toEqual([12]);
    expect(await ask(chain).text).toBe("Done.");
    expect(waits).toEqual([12]);
  });

  it("stops telling a listener once it is removed", async () => {
    const a = scripted("a", [limit({ "retry-after": "5" }), "A back."]);
    const chain = chainModels([a.slot]);
    const waits: number[] = [];
    chain.chain!.onWait((seconds) => waits.push(seconds))();
    const result = ask(chain).text;
    await vi.advanceTimersByTimeAsync(5_000);
    await result;
    expect(waits).toEqual([]);
  });

  it("keeps a newer listener when an older one is removed, and a second replaces the first", async () => {
    const a = scripted("a", [limit({ "retry-after": "5" }), "A back."]);
    const chain = chainModels([a.slot]);
    const first: number[] = [];
    const second: number[] = [];
    const removeFirst = chain.chain!.onWait((s) => first.push(s));
    chain.chain!.onWait((s) => second.push(s));
    removeFirst();
    const result = ask(chain).text;
    await vi.advanceTimersByTimeAsync(5_000);
    await result;
    expect(first).toEqual([]);
    expect(second).toEqual([5]);
  });

  it("rejects promptly when aborted during that wait", async () => {
    const a = scripted("a", [limit({ "retry-after": "30" })]);
    const controller = new AbortController();
    const result = ask(chainModels([a.slot]), controller.signal).text;
    const settled = expect(result).rejects.toBeDefined();
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort(new Error("deadline"));
    await settled;
    expect(a.calls).toHaveLength(1);
  });

  it("still ends in the quota error when every model is out for the day", async () => {
    const a = scripted("a", [limit({ "retry-after": "7200" }, "per day")]);
    const errors: unknown[] = [];
    await streamText({ model: chainModels([a.slot]).model, prompt: "hi", onError: ({ error }) => void errors.push(error) }).consumeStream();
    expect(errors).toMatchObject([{ code: "LLM_QUOTA_EXHAUSTED" }]);
  });

  it("lists every model that served, in order and distinct", async () => {
    const a = scripted("a", ["One.", limit({ "retry-after": "10" })]);
    const b = scripted("b", ["Two.", "Three."]);
    const chain = chainModels([a.slot, b.slot]);
    expect(chain.chain!.servedModels()).toEqual([]);
    await ask(chain).text;
    await ask(chain).text;
    await ask(chain).text;
    expect(chain.chain!.servedModels()).toEqual([a.slot.id, b.slot.id]);
  });
});

describe("per-minute 429 that never clears", () => {
  const failure = async (chain: ResolvedModel) => {
    const run = ask(chain);
    const settled = run.text.then(() => undefined, (e: unknown) => e);
    for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(1_000);
    return settled;
  };

  it("stops after the cap and the SDK does not retry the error", async () => {
    const a = scripted("a", Array.from({ length: 100 }, () => limit({ "retry-after": "1" })));
    const error = await failure(chainModels([a.slot]));
    expect(APICallError.isInstance(error) && error.isRetryable).toBe(false);
    expect(a.calls).toHaveLength(9);
  });

  it("ends in the provider's error before the function budget when the waits would pass it", async () => {
    const a = scripted("a", Array.from({ length: 100 }, () => limit({ "retry-after": "60" })));
    const run = ask(chainModels([a.slot]));
    const settled = run.text.then(() => undefined, (e: unknown) => e);
    await vi.advanceTimersByTimeAsync(100_000);
    const error = await settled;
    expect(APICallError.isInstance(error) && error.isRetryable).toBe(false);
    expect(a.calls).toHaveLength(2);
  });

  it("rethrows at once when the request is larger than the whole bucket", async () => {
    const a = scripted("a", [limit({}, "Request too large on tokens per minute (TPM): Limit 8000, Used 0, Requested 9000")]);
    const b = scripted("b", ["Wrong."]);
    const error = await failure(chainModels([a.slot, b.slot]));
    expect(APICallError.isInstance(error) && error.isRetryable).toBe(false);
    expect(a.calls).toHaveLength(1);
    expect(b.calls).toHaveLength(0);
  });
});

describe("per-model call options", () => {
  const bodies: Record<string, unknown>[] = [];
  const groq = createGroq({
    apiKey: "test",
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init!.body)));
      return new Response(
        JSON.stringify({ id: "x", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }),
        { headers: { "content-type": "application/json" } },
      );
    },
  });
  const slot = (name: string) => ({ id: `groq:${name}`, provider: "groq", model: groq(name) }) as ResolvedModel;

  it("sends reasoning_effort low to gpt-oss, nothing to other Groq models, and never max_tokens", async () => {
    bodies.length = 0;
    await generateText({ model: chainModels([slot("openai/gpt-oss-20b")]).model, prompt: "hi" });
    await generateText({ model: chainModels([slot("qwen/qwen3.8-27b")]).model, prompt: "hi" });
    expect(bodies[0]).toMatchObject({ model: "openai/gpt-oss-20b", reasoning_effort: "low" });
    expect(bodies[1]).not.toHaveProperty("reasoning_effort");
    for (const body of bodies) expect(body).not.toHaveProperty("max_tokens");
  });

  it("keeps an effort the caller set", async () => {
    bodies.length = 0;
    await generateText({ model: chainModels([slot("openai/gpt-oss-120b")]).model, prompt: "hi", providerOptions: { groq: { reasoningEffort: "high" } } });
    expect(bodies[0]).toMatchObject({ reasoning_effort: "high" });
  });

  const ollama = createOpenAICompatible({
    name: "ollama",
    baseURL: "http://localhost:11434/v1",
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init!.body)));
      return new Response(
        JSON.stringify({ id: "x", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }),
        { headers: { "content-type": "application/json" } },
      );
    },
  });
  const local = (name: string) => ({ id: `ollama:${name}`, provider: "ollama", model: ollama(name) }) as ResolvedModel;

  it("turns thinking off for a local Ollama model unless the caller set an effort", async () => {
    bodies.length = 0;
    await generateText({ model: chainModels([local("qwen3:14b")]).model, prompt: "hi" });
    await generateText({ model: chainModels([local("qwen3:14b")]).model, prompt: "hi", providerOptions: { ollama: { reasoningEffort: "medium" } } });
    expect(bodies[0]).toMatchObject({ model: "qwen3:14b", reasoning_effort: "none" });
    expect(bodies[1]).toMatchObject({ reasoning_effort: "medium" });
  });

  it("leaves gpt-oss on Ollama at its own effort, since it cannot stop thinking", async () => {
    bodies.length = 0;
    await generateText({ model: chainModels([local("gpt-oss:20b")]).model, prompt: "hi" });
    await generateText({ model: chainModels([local("hf.co/unsloth/gpt-oss-20b-GGUF")]).model, prompt: "hi" });
    for (const body of bodies) expect(body).not.toHaveProperty("reasoning_effort");
  });
});

describe("malformed tool call rejected by Groq", () => {
  const sse = (...chunks: object[]) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  const delta = (d: object, finish: string | null = null) => ({ id: "x", created: 1, model: "m", choices: [{ index: 0, delta: d, finish_reason: finish }] });
  // Groq opens the stream (HTTP 200), then reports the rejection as an error chunk, after any reasoning it streamed.
  const rejection = sse(delta({ role: "assistant", reasoning: "thinking" }), {
    error: { message: "Tool call validation failed: tool call validation failed: attempted to call tool 'search_restaurants<|channel|>commentary' which was not in request.tools", type: "invalid_request_error", code: "tool_use_failed" },
  });
  const reply = (text: string) => sse(delta({ role: "assistant", content: text }), delta({}, "stop"));

  /** Groq models that answer each request with the next scripted SSE body. */
  function groqSlots(names: string[], bodies: Record<string, string[]>, onRequest?: () => void) {
    const seen: string[] = [];
    const groq = createGroq({
      apiKey: "test",
      fetch: async (_url, init) => {
        const name = JSON.parse(String(init!.body)).model as string;
        seen.push(name);
        onRequest?.();
        const body = bodies[name]!.shift() ?? reply("Done.");
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      },
    });
    return { slots: names.map((n) => ({ id: `groq:${n}`, provider: "groq", model: groq(n) }) as ResolvedModel), seen };
  }
  const run = async (chain: ResolvedModel, abortSignal?: AbortSignal) => {
    const errors: unknown[] = [];
    let text = "";
    await streamText({
      model: chain.model,
      prompt: "hi",
      abortSignal,
      onChunk: ({ chunk }) => void (chunk.type === "text-delta" && (text += chunk.text)),
      onError: ({ error }) => void errors.push(error),
    }).consumeStream();
    return { text, errors };
  };

  it("sends the same request again and the user sees only the second answer", async () => {
    const { slots, seen } = groqSlots(["a"], { a: [rejection, reply("Hello.")] });
    const chain = chainModels(slots);
    const { text, errors } = await run(chain);
    expect(text).toBe("Hello.");
    expect(errors).toEqual([]);
    expect(seen).toEqual(["a", "a"]);
    expect(chain.chain!.rejectedRequests()).toBe(1);
  });

  it("retries the same model first, then the next ready model, and at most twice", async () => {
    const { slots, seen } = groqSlots(["a", "b"], { a: [rejection, rejection, rejection], b: [rejection] });
    const chain = chainModels(slots);
    const { text, errors } = await run(chain);
    expect(seen).toEqual(["a", "a", "b"]);
    expect(chain.chain!.rejectedRequests()).toBe(3);
    expect(text).toBe("");
    expect(errors).toHaveLength(1);
    expect(String((errors[0] as Error).message)).toContain("Tool call validation failed");
  });

  it("passes the error through after text was already sent, without a retry", async () => {
    const afterText = sse(delta({ role: "assistant", content: "Part" }), { error: { message: "Tool call validation failed: x", type: "invalid_request_error" } });
    const { slots, seen } = groqSlots(["a"], { a: [afterText, reply("Again.")] });
    const { text, errors } = await run(chainModels(slots));
    expect(seen).toEqual(["a"]);
    expect(text).toBe("Part");
    expect(errors).toHaveLength(1);
  });

  it.each(["Failed to parse tool call arguments as JSON", "Failed to call a function. Please adjust your prompt. See 'failed_generation' for more details."])("also sends the request again after Groq's %s", async (message) => {
    const malformed = sse(delta({ role: "assistant", reasoning: "thinking" }), { error: { message, type: "invalid_request_error" } });
    const { slots, seen } = groqSlots(["a"], { a: [malformed, reply("Hello.")] });
    const { text, errors } = await run(chainModels(slots));
    expect(text).toBe("Hello.");
    expect(errors).toEqual([]);
    expect(seen).toEqual(["a", "a"]);
  });

  it("does not retry other 400s", async () => {
    const other = sse({ error: { message: "Request too large", type: "invalid_request_error" } });
    const { slots, seen } = groqSlots(["a"], { a: [other, reply("Again.")] });
    const { errors } = await run(chainModels(slots));
    expect(seen).toEqual(["a"]);
    expect(errors).toHaveLength(1);
  });

  it("does not retry once the turn is aborted", async () => {
    const controller = new AbortController();
    const { slots, seen } = groqSlots(["a"], { a: [rejection, reply("Again.")] }, () => controller.abort(new Error("deadline")));
    await run(chainModels(slots), controller.signal);
    expect(seen).toEqual(["a"]);
  });

  it("retries a rejected non-streaming call the same way", async () => {
    let calls = 0;
    const groq = createGroq({
      apiKey: "test",
      fetch: async () => {
        if (++calls === 1) return new Response(JSON.stringify({ error: { message: "Tool call validation failed: bad", type: "invalid_request_error", code: "tool_use_failed" } }), { status: 400, headers: { "content-type": "application/json" } });
        return new Response(JSON.stringify({ id: "x", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), { headers: { "content-type": "application/json" } });
      },
    });
    const slot = { id: "groq:a", provider: "groq", model: groq("a") } as ResolvedModel;
    expect((await generateText({ model: chainModels([slot]).model, prompt: "hi" })).text).toBe("ok");
    expect(calls).toBe(2);
  });
});

describe("429s from other providers", () => {
  const rejected = (message: string, responseBody = "") =>
    new APICallError({ message, url: "https://api.test", requestBodyValues: {}, statusCode: 429, responseHeaders: {}, responseBody, isRetryable: true });

  it("reads a per-minute wait from a Gemini 'retry in Ns' text and serves the next model", async () => {
    const a = scripted("a", [rejected("Quota exceeded for metric: generate_content_requests_per_minute. Please retry in 12.5s.")]);
    const b = scripted("b", ["From B.", "B two."]);
    const chain = chainModels([a.slot, b.slot]);
    expect(await ask(chain).text).toBe("From B.");
    vi.advanceTimersByTime(12_000);
    expect(await ask(chain).text).toBe("B two.");
    vi.advanceTimersByTime(1_000);
    expect(a.calls).toHaveLength(1);
  });

  it("reads a retryDelay from the response body", async () => {
    const a = scripted("a", [rejected("Resource exhausted", '{"details":[{"retryDelay":"20s"}]}'), "A back."]);
    const b = scripted("b", ["B one.", "B two."]);
    const chain = chainModels([a.slot, b.slot]);
    await ask(chain).text;
    vi.advanceTimersByTime(19_000);
    expect(await ask(chain).text).toBe("B two.");
    vi.advanceTimersByTime(1_000);
    expect(await ask(chain).text).toBe("A back.");
  });

  it("reads Groq's 'try again in' text with its units", async () => {
    const a = scripted("a", [rejected("Rate limit reached. Please try again in 1m6.5s."), "A back."]);
    const b = scripted("b", ["B one.", "B two."]);
    const chain = chainModels([a.slot, b.slot]);
    await ask(chain).text;
    vi.advanceTimersByTime(66_000);
    expect(await ask(chain).text).toBe("B two.");
    vi.advanceTimersByTime(1_000);
    expect(await ask(chain).text).toBe("A back.");
  });

  it("treats a hinted wait under a second as a one-second cooldown", async () => {
    const a = scripted("a", [rejected("Too many requests, retry in 500ms"), "A back."]);
    const b = scripted("b", ["B one.", "B two."]);
    const chain = chainModels([a.slot, b.slot]);
    await ask(chain).text;
    expect(await ask(chain).text).toBe("B two.");
    vi.advanceTimersByTime(1_000);
    expect(await ask(chain).text).toBe("A back.");
  });

  it("treats a 429 with no hint as a short cooldown and falls to the next model", async () => {
    const a = scripted("a", [rejected("Too many requests"), "A back."]);
    const b = scripted("b", ["B one.", "B two."]);
    const chain = chainModels([a.slot, b.slot]);
    expect(await ask(chain).text).toBe("B one.");
    vi.advanceTimersByTime(29_000);
    expect(await ask(chain).text).toBe("B two.");
    vi.advanceTimersByTime(1_000);
    expect(await ask(chain).text).toBe("A back.");
  });

  it.each([
    ["insufficient_quota in the body", rejected("You exceeded your current quota", '{"error":{"code":"insufficient_quota"}}')],
    ["PerDay in a Gemini quota id", rejected("Quota exceeded for GenerateRequestsPerDayPerProjectPerModel-FreeTier. Please retry in 12s")],
  ])("ends in the quota error for %s", async (_name, error) => {
    const a = scripted("a", [error]);
    const errors: unknown[] = [];
    await streamText({ model: chainModels([a.slot]).model, prompt: "hi", onError: ({ error }) => void errors.push(error) }).consumeStream();
    expect(errors).toMatchObject([{ code: "LLM_QUOTA_EXHAUSTED" }]);
  });
});
