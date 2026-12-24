import { generateText } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DomainError } from "@/server/errors";
import { defaultModelId, isModelId, resolveModel } from "@/server/agent/models";

const KEYS = [
  "MODEL_ID", "OPENROUTER_API_KEY", "GROQ_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY",
  "DEEPSEEK_API_KEY", "MISTRAL_API_KEY", "XAI_API_KEY", "CEREBRAS_API_KEY", "TOGETHER_API_KEY", "FIREWORKS_API_KEY",
  "OLLAMA_BASE_URL", "OPENAI_COMPATIBLE_BASE_URL", "OPENAI_COMPATIBLE_API_KEY",
];

beforeEach(() => KEYS.forEach((k) => vi.stubEnv(k, "")));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Sends one request through the model and returns what reached the wire. */
async function wire(id: string) {
  const fetchMock = vi.fn(async () => Response.json({ id: "x", choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  vi.stubGlobal("fetch", fetchMock);
  const { model } = await resolveModel(id);
  await generateText({ model, prompt: "hi", maxRetries: 0 });
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string>; body: string }];
  return { url, auth: new Headers(init.headers).get("authorization"), body: JSON.parse(init.body) as { model: string } };
}

describe("hosted OpenAI-compatible providers", () => {
  it.each([
    ["deepseek", "DEEPSEEK_API_KEY", "https://api.deepseek.com/chat/completions", "deepseek-flash"],
    ["mistral", "MISTRAL_API_KEY", "https://api.mistral.ai/v1/chat/completions", "mistral-large-latest"],
    ["xai", "XAI_API_KEY", "https://api.grok.com/v1/chat/completions", "grok-4.7"],
    ["cerebras", "CEREBRAS_API_KEY", "https://api.cerebras.ai/v1/chat/completions", "qwen-3.8-27b"],
    ["together", "TOGETHER_API_KEY", "https://api.together.ai/v1/chat/completions", "deepseek-ai/DeepSeek-V4.1-Flash"],
    ["fireworks", "FIREWORKS_API_KEY", "https://api.fireworks.ai/inference/v1/chat/completions", "accounts/fireworks/models/kimi-k2-instruct-0905"],
  ])("%s sends its model and key to its own endpoint", async (provider, keyEnv, url, model) => {
    vi.stubEnv(keyEnv, "k-123");
    expect(defaultModelId()).toBe(`${provider}:${model}`);
    expect(await wire(`${provider}:${model}`)).toEqual({ url, auth: "Bearer k-123", body: expect.objectContaining({ model }) });
  });

  it("asks for the key when it is missing", async () => {
    await expect(resolveModel("deepseek:deepseek-flash")).rejects.toMatchObject({ code: "LLM_UNAVAILABLE", hint: "Set DEEPSEEK_API_KEY." });
  });
});

describe("local and custom servers", () => {
  it("ollama needs no key, keeps a colon in the model name and uses the base URL", async () => {
    vi.stubEnv("OLLAMA_BASE_URL", "http://localhost:11434/v1");
    expect(defaultModelId()).toBe("ollama:qwen3:8b");
    expect(await wire("ollama:llama3.1:8b")).toEqual({ url: "http://localhost:11434/v1/chat/completions", auth: null, body: expect.objectContaining({ model: "llama3.1:8b" }) });
  });

  it("custom takes any model name and an optional key", async () => {
    vi.stubEnv("OPENAI_COMPATIBLE_BASE_URL", "https://opencode.ai/zen/v1");
    expect(await wire("custom:big-pickle")).toMatchObject({ url: "https://opencode.ai/zen/v1/chat/completions", auth: null, body: { model: "big-pickle" } });
    vi.stubEnv("OPENAI_COMPATIBLE_API_KEY", "sk-z");
    expect((await wire("custom:big-pickle")).auth).toBe("Bearer sk-z");
  });

  it("names the base URL variable when it is missing", async () => {
    for (const [id, env] of [["ollama:qwen3:8b", "OLLAMA_BASE_URL"], ["custom:big-pickle", "OPENAI_COMPATIBLE_BASE_URL"]]) {
      const error = await resolveModel(id!).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DomainError);
      expect(error).toMatchObject({ code: "LLM_UNAVAILABLE", hint: `Set ${env}.` });
    }
  });

  it("custom has no default model, so it never becomes the default by itself", () => {
    vi.stubEnv("OPENAI_COMPATIBLE_BASE_URL", "https://opencode.ai/zen/v1");
    expect(() => defaultModelId()).toThrow(/not configured/);
    vi.stubEnv("MODEL_ID", "custom:big-pickle");
    expect(defaultModelId()).toBe("custom:big-pickle");
  });
});

describe("model ids", () => {
  it("accepts every provider, and model names that contain a colon", () => {
    for (const id of ["deepseek:deepseek-flash", "mistral:x", "xai:x", "cerebras:x", "together:a/b", "fireworks:accounts/f/models/m", "ollama:qwen3:8b", "custom:big-pickle", "groq:openai/gpt-oss-120b"]) {
      expect(isModelId(id), id).toBe(true);
    }
    for (const id of ["nope:model", "ollama:", ":model", "ollama"]) expect(isModelId(id), id).toBe(false);
  });

  it("keeps the original providers ahead of the new ones when several keys are set", () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "k");
    vi.stubEnv("OLLAMA_BASE_URL", "http://localhost:11434/v1");
    expect(defaultModelId()).toBe("deepseek:deepseek-flash");
    vi.stubEnv("GOOGLE_GENERATIVE_AI_API_KEY", "k");
    expect(defaultModelId()).toBe("google:gemini-2.5-flash");
    vi.stubEnv("GROQ_API_KEY", "k");
    expect(defaultModelId()).toBe("groq:openai/gpt-oss-120b");
    vi.stubEnv("OPENROUTER_API_KEY", "k");
    expect(defaultModelId()).toBe("openrouter:anthropic/claude-haiku-5.5");
  });

  it("lists what to set when nothing is configured", () => {
    expect(() => defaultModelId()).toThrow(DomainError);
    try {
      defaultModelId();
    } catch (e) {
      const hint = (e as DomainError).hint ?? "";
      for (const name of ["GROQ_API_KEY", "DEEPSEEK_API_KEY", "OLLAMA_BASE_URL", "OPENAI_COMPATIBLE_BASE_URL"]) expect(hint).toContain(name);
    }
  });
});
