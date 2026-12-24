import { APICallError, wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";

import { DomainError } from "@/server/errors";

const NATIVE_PROVIDERS = ["openrouter", "groq", "anthropic", "openai", "google"] as const;
type NativeProvider = (typeof NATIVE_PROVIDERS)[number];

const KEY_ENV: Record<NativeProvider, string> = {
  openrouter: "OPENROUTER_API_KEY",
  groq: "GROQ_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
};

/** Used when MODEL_ID is unset: the first provider with a key wins. Override any of them with MODEL_ID. */
const DEFAULT_MODEL: Record<NativeProvider, string> = {
  openrouter: "anthropic/claude-haiku-5.5",
  groq: "openai/gpt-oss-120b",
  anthropic: "claude-haiku-5-5",
  openai: "gpt-5-mini",
  google: "gemini-2.5-flash",
};

interface Endpoint {
  /** Set to enable the provider. Without it the provider is enabled by its base URL variable. */
  keyEnv?: string;
  /** Read as the base URL when `baseUrl` is not fixed; setting it enables the provider. */
  baseUrlEnv?: string;
  baseUrl?: string;
  /** Used when MODEL_ID is unset; a provider without one is only reached through an explicit id. */
  model?: string;
  /** The key is sent when set but never required (a local server). */
  keyOptional?: boolean;
}

/** Providers that speak the OpenAI chat API with tool calling, all served by one client. Base URLs and models are from each provider's docs. */
const COMPATIBLE: Record<string, Endpoint> = {
  deepseek: { keyEnv: "DEEPSEEK_API_KEY", baseUrl: "https://api.deepseek.com", model: "deepseek-flash" },
  mistral: { keyEnv: "MISTRAL_API_KEY", baseUrl: "https://api.mistral.ai/v1", model: "mistral-large-latest" },
  xai: { keyEnv: "XAI_API_KEY", baseUrl: "https://api.grok.com/v1", model: "grok-4.7" },
  cerebras: { keyEnv: "CEREBRAS_API_KEY", baseUrl: "https://api.cerebras.ai/v1", model: "qwen-3.8-27b" },
  together: { keyEnv: "TOGETHER_API_KEY", baseUrl: "https://api.together.ai/v1", model: "deepseek-ai/DeepSeek-V4.1-Flash" },
  fireworks: { keyEnv: "FIREWORKS_API_KEY", baseUrl: "https://api.fireworks.ai/inference/v1", model: "accounts/fireworks/models/kimi-k2-instruct-0905" },
  ollama: { baseUrlEnv: "OLLAMA_BASE_URL", model: "qwen3:8b" },
  custom: { keyEnv: "OPENAI_COMPATIBLE_API_KEY", baseUrlEnv: "OPENAI_COMPATIBLE_BASE_URL", keyOptional: true },
};

// The native providers come first, so adding a compatible one never changes which model is the default.
export const PROVIDERS = [...NATIVE_PROVIDERS, ...Object.keys(COMPATIBLE)] as readonly string[];
export type Provider = string;

/** The variable that enables a provider: its key, or for a local or custom server its base URL. */
function enablingEnv(provider: string): string {
  const endpoint = COMPATIBLE[provider];
  return endpoint ? (endpoint.baseUrlEnv ?? endpoint.keyEnv!) : KEY_ENV[provider as NativeProvider];
}

export interface ResolvedModel {
  /** "provider:model", e.g. "openrouter:anthropic/claude-haiku-5.5". */
  id: string;
  provider: Provider;
  model: LanguageModel;
  /**
   * Set on a model chain: the model that served the latest request, every distinct model that served this chain's requests in order,
   * how many requests the provider rejected for a malformed tool call (billed, but their usage never reaches the SDK), and how long until any model can serve again.
   * onWait registers the one listener told, in whole seconds, before each sleep while every model is cooling; it returns a function that removes it.
   */
  chain?: { served(): string; servedModels(): string[]; rejectedRequests(): number; exhaustedFor(): number | undefined; onWait(listener: (seconds: number) => void): () => void };
}

const defaultModel = (provider: string): string | undefined => COMPATIBLE[provider]?.model ?? DEFAULT_MODEL[provider as NativeProvider];

export function defaultModelId(): string {
  if (process.env.MODEL_ID) return process.env.MODEL_ID;
  const provider = PROVIDERS.find((p) => process.env[enablingEnv(p)] && defaultModel(p));
  if (!provider) {
    throw new DomainError("LLM_UNAVAILABLE", "Genie's language model is not configured on this server.", {
      hint: `Set one of ${PROVIDERS.map(enablingEnv).join(", ")} (and optionally MODEL_ID=provider:model). A custom server needs MODEL_ID=custom:<model>.`,
    });
  }
  return `${provider}:${defaultModel(provider)}`;
}

/** Models a caller may pick per request (evals compare them). Always includes the default. */
export function allowedModelIds(): string[] {
  const extra = (process.env.GENIE_ALLOWED_MODELS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return [...new Set([defaultModelId(), ...fallbackModelIds(), ...extra])];
}

/** GENIE_FALLBACK_MODELS: tried in order after the default model when its daily quota is gone. */
export function fallbackModelIds(): string[] {
  return (process.env.GENIE_FALLBACK_MODELS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

/** True when `id` looks like "provider:model" with a known provider. */
export function isModelId(id: string): boolean {
  const sep = id.indexOf(":");
  return sep > 0 && PROVIDERS.includes(id.slice(0, sep) as Provider) && sep < id.length - 1;
}

export const DAILY_LIMIT_FALLBACK_SECONDS = 3_600;
const SDK_MAX_WAIT_SECONDS = 60;

// Per server instance and only a hint: a cold instance learns the same from its first 429.
const exhaustedUntil = new Map<string, number>();
const remaining = new Map<string, number>();
/** Per-minute bucket cooldowns: a model is skipped until then. */
const coolingUntil = new Map<string, number>();

/** Provider-reported requests left today for a model, from its latest response. */
export function requestsLeft(id: string): number | undefined {
  return remaining.get(id);
}

const secondsLeft = (id: string) => Math.ceil(((exhaustedUntil.get(id) ?? 0) - Date.now()) / 1000);

/** "1m26.4s" or "7.66s" to seconds. */
function durationSeconds(value: string): number {
  return [...value.matchAll(/(\d+(?:\.\d+)?)(h|ms|m|s)/g)].reduce((sum, [, n, unit]) => sum + Number(n) * { h: 3600, m: 60, s: 1, ms: 0.001 }[unit as "h" | "m" | "s" | "ms"], 0);
}

const NO_HINT_WAIT_SECONDS = 30;

/** The provider's own wait for a 429, in seconds: the retry-after header, else a "retry in 1m30s" text or a retryDelay field in the body. */
function hintedWait(error: APICallError): number {
  const retryAfter = Number.parseFloat(error.responseHeaders?.["retry-after"] ?? "");
  if (retryAfter > 0) return retryAfter;
  const [, hint] = /(?:(?:re)?try(?: again)? in |retryDelay"?\s*:\s*"?)((?:\d+(?:\.\d+)?(?:h|ms|m|s))+)/i.exec(`${error.message} ${error.responseBody ?? ""}`) ?? [];
  return hint ? durationSeconds(hint) : 0;
}

/** Seconds until a 429 clears when it is a daily quota, else undefined: short waits are the SDK's to retry. */
function dailyQuotaWait(error: unknown): number | undefined {
  if (!APICallError.isInstance(error) || error.statusCode !== 429) return undefined;
  const wait = hintedWait(error);
  if (wait > SDK_MAX_WAIT_SECONDS) return wait;
  return /per ?day|daily|\b[RT]PD\b|insufficient_quota/i.test(`${error.message} ${error.responseBody ?? ""}`) ? DAILY_LIMIT_FALLBACK_SECONDS : undefined;
}

type ModelV4 = Parameters<NonNullable<LanguageModelMiddleware["wrapStream"]>>[0]["model"];
type CallParams = Parameters<ModelV4["doGenerate"]>[0];

/** Any 429 that is not a daily quota clears within a minute: seconds to wait, from the provider's hint, else a default. */
function perMinuteWait(error: unknown): number | undefined {
  if (!APICallError.isInstance(error) || error.statusCode !== 429) return undefined;
  return Math.max(1, Math.ceil(hintedWait(error) || NO_HINT_WAIT_SECONDS));
}

/**
 * Default reasoning effort per model, unless the caller set one. gpt-oss spends most of its tokens thinking and Groq's free tier
 * bills by the minute, so it gets low. A model on a local Ollama server thinks at laptop speed, which alone outlasts a turn, so it
 * gets none; gpt-oss there keeps its own effort, as it cannot stop thinking.
 */
function defaultEffort(id: string): { key: string; effort: string } | undefined {
  if (id.startsWith("groq:openai/gpt-oss")) return { key: "groq", effort: "low" };
  if (id.startsWith("ollama:") && !id.startsWith("ollama:gpt-oss")) return { key: "ollama", effort: "none" };
  return undefined;
}

function withReasoning(id: string, params: CallParams): CallParams {
  const preset = defaultEffort(id);
  if (!preset || params.providerOptions?.[preset.key]?.reasoningEffort !== undefined) return params;
  return { ...params, providerOptions: { ...params.providerOptions, [preset.key]: { ...params.providerOptions?.[preset.key], reasoningEffort: preset.effort } } };
}

const MAX_RATE_LIMITS_PER_CALL = 8;
/** Groq refuses a call to a tool that is not in request.tools, e.g. a name with a leaked harmony tag ("search_restaurants<|channel|>commentary"). */
const MAX_TOOL_REJECTIONS_PER_CALL = 2;
/** /api/chat is killed at 120 s, so a call that would still be waiting past this ends in the provider's error instead of a dropped stream. */
const MAX_WAIT_MS = 90_000;

/** The same error, but the SDK must not retry it: the chain already did, and a retry would reset its cap. */
const final = (e: APICallError) => new APICallError({ message: e.message, url: e.url, requestBodyValues: e.requestBodyValues, statusCode: e.statusCode, responseHeaders: e.responseHeaders, responseBody: e.responseBody, cause: e.cause, isRetryable: false });

/** A request bigger than the whole bucket ("Limit 8000, Requested 9000") never fits, however long it waits. */
function exceedsBucket({ message }: APICallError): boolean {
  const [, limit, requested] = /Limit (\d+), (?:Used \d+, )?Requested (\d+)/.exec(message) ?? [];
  return Number(requested) > Number(limit);
}

/** Groq's tool_use_failed 400s, whose code the stream error drops: the model's tool call was malformed (a name with a leaked tag, arguments that are not JSON), so nothing ran. */
const TOOL_USE_FAILED = /tool call validation failed|failed to parse tool call arguments|failed to call a function/i;

function toolCallRejected(error: unknown): boolean {
  const e = error as { statusCode?: number; message?: unknown; responseBody?: unknown } | null;
  if (e?.statusCode !== 400) return false;
  return TOOL_USE_FAILED.test(String(e.message)) || String(e.responseBody).includes("tool_use_failed");
}

type StreamResult = Awaited<ReturnType<ModelV4["doStream"]>>;
type StreamPart = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;
/** Parts that show the user something or start a tool: from here an error can no longer be retried without repeating output. */
const COMMITTING_PARTS = new Set(["text-delta", "tool-input-start", "tool-call", "finish"]);

/**
 * Groq reports the rejection as an error part inside a stream it already opened (HTTP 200), so it never
 * reaches route()'s catch. Hold the parts before the first committing one and throw a rejection found
 * there; any other error, or a rejection after a commit, passes through unchanged.
 */
async function holdUntilCommit(result: StreamResult): Promise<StreamResult> {
  const reader = result.stream.getReader();
  const held: StreamPart[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.type === "error" && toolCallRejected(value.error)) {
      await reader.cancel();
      throw value.error;
    }
    held.push(value);
    if (value.type === "error" || COMMITTING_PARTS.has(value.type)) break;
  }
  const stream = new ReadableStream<StreamPart>({
    start: (controller) => held.forEach((part) => controller.enqueue(part)),
    pull: async (controller) => {
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return { ...result, stream };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * One model that sends every request to the first of `slots` that is neither out of daily quota
 * nor cooling from a per-minute limit. A 429 produced no output, so the same request goes to the
 * next slot and nothing runs twice. When every slot is cooling the call waits for the earliest
 * cooldown. The chain swallows these 429s, so the SDK's own retry never waits on them.
 */
export function chainModels(slots: ResolvedModel[]): ResolvedModel {
  let served = slots[0]!.id;
  const servedModels: string[] = [];
  let rejectedRequests = 0;
  // Per chain, and a chain serves one turn: the module-level cooldown maps stay free of any caller.
  let waitListener: ((seconds: number) => void) | undefined;
  const exhaustedFor = () => {
    const waits = slots.map((s) => secondsLeft(s.id));
    return waits.every((w) => w > 0) ? Math.min(...waits) : undefined;
  };
  async function route<R extends { response?: { headers?: Record<string, string | undefined> } }>(
    params: CallParams,
    call: (model: ModelV4, params: CallParams) => PromiseLike<R>,
  ): Promise<R> {
    const deadline = Date.now() + MAX_WAIT_MS;
    let lastLimit: APICallError | undefined;
    // The slot that rejected a tool call twice; the last retry prefers another one.
    let rejectedTwice: ResolvedModel | undefined;
    // The cooldown end already told to the listener. A timer can fire a few ms before the clock reaches it, and the
    // short wait that follows must not show the user a second notice.
    let announced = 0;
    for (let limited = 0, rejected = 0; ; ) {
      const open = slots.filter((s) => secondsLeft(s.id) <= 0);
      const notCooling = open.filter((s) => (coolingUntil.get(s.id) ?? 0) <= Date.now());
      const ready = notCooling.find((s) => s !== rejectedTwice) ?? notCooling[0];
      if (!ready) {
        if (open.length === 0) break;
        const until = Math.min(...open.map((s) => coolingUntil.get(s.id)!));
        const wait = until - Date.now();
        // Cooling slots outlive this call only through an earlier 429 here, so lastLimit is set once a wait can pass the deadline.
        if (until > deadline && lastLimit) throw final(lastLimit);
        if (until !== announced) waitListener?.(Math.ceil(wait / 1000));
        announced = until;
        await sleep(wait, params.abortSignal);
        continue;
      }
      try {
        const result = await call(ready.model as ModelV4, withReasoning(ready.id, params));
        served = ready.id;
        if (!servedModels.includes(ready.id)) servedModels.push(ready.id);
        const headers = result.response?.headers;
        const header = headers?.["x-ratelimit-remaining-requests"];
        if (header !== undefined && !Number.isNaN(Number(header))) {
          remaining.set(ready.id, Number(header));
          // Out of requests until the provider's reset time (1 h when it gives none).
          if (Number(header) === 0) exhaustedUntil.set(ready.id, Date.now() + 1000 * (durationSeconds(headers?.["x-ratelimit-reset-requests"] ?? "") || DAILY_LIMIT_FALLBACK_SECONDS));
        }
        return result;
      } catch (error) {
        if (toolCallRejected(error)) rejectedRequests++;
        // Nothing ran, so the same request is safe to send again, unless the turn is over.
        if (toolCallRejected(error) && !params.abortSignal?.aborted && Date.now() < deadline && ++rejected <= MAX_TOOL_REJECTIONS_PER_CALL) {
          if (rejected === MAX_TOOL_REJECTIONS_PER_CALL) rejectedTwice = ready;
          continue;
        }
        const daily = dailyQuotaWait(error);
        const minute = daily === undefined ? perMinuteWait(error) : undefined;
        if (daily === undefined && minute === undefined) throw error;
        if (daily !== undefined) {
          remaining.set(ready.id, 0);
          exhaustedUntil.set(ready.id, Date.now() + daily * 1000);
        } else {
          if (exceedsBucket(error as APICallError)) throw final(error as APICallError);
          coolingUntil.set(ready.id, Date.now() + minute! * 1000);
          lastLimit = error as APICallError;
          // A bucket that never refills ends in the provider's own error, not an endless loop.
          if (++limited > MAX_RATE_LIMITS_PER_CALL) throw final(error as APICallError);
        }
      }
    }
    throw new DomainError("LLM_QUOTA_EXHAUSTED", "Genie's free model quota is used up for now.", { details: { retry_after_seconds: exhaustedFor() ?? DAILY_LIMIT_FALLBACK_SECONDS } });
  }
  const model = wrapLanguageModel({
    model: slots[0]!.model as ModelV4,
    middleware: {
      specificationVersion: "v4",
      wrapGenerate: ({ params }) => route(params, (m, p) => m.doGenerate(p)),
      wrapStream: ({ params }) => route(params, async (m, p) => holdUntilCommit(await m.doStream(p))),
    },
  });
  const chain = {
    served: () => served,
    servedModels: () => [...servedModels],
    rejectedRequests: () => rejectedRequests,
    exhaustedFor,
    onWait: (listener: (seconds: number) => void) => {
      waitListener = listener;
      return () => {
        if (waitListener === listener) waitListener = undefined;
      };
    },
  };
  return { id: slots[0]!.id, provider: slots[0]!.provider, model, chain };
}

/** The model for a turn. A pinned id (a client that chose its model) gets no fallbacks. */
export async function resolveChain(pinned?: string): Promise<ResolvedModel> {
  const ids = pinned ? [pinned] : [...new Set([defaultModelId(), ...fallbackModelIds()])];
  return chainModels(await Promise.all(ids.map((id) => resolveModel(id))));
}

const unavailable = (id: string, env: string) => new DomainError("LLM_UNAVAILABLE", `Genie's model ${id} is not available on this server.`, { hint: `Set ${env}.` });

async function resolveCompatible(id: string, provider: string, name: string, endpoint: Endpoint): Promise<ResolvedModel> {
  const baseURL = endpoint.baseUrl ?? process.env[endpoint.baseUrlEnv!];
  if (!baseURL) throw unavailable(id, endpoint.baseUrlEnv!);
  const apiKey = endpoint.keyEnv ? process.env[endpoint.keyEnv] : undefined;
  if (!apiKey && endpoint.keyEnv && !endpoint.keyOptional) throw unavailable(id, endpoint.keyEnv);
  const { createOpenAICompatible } = await import("@ai-sdk/openai-compatible");
  return { id, provider, model: createOpenAICompatible({ name: provider, baseURL, apiKey })(name) };
}

export async function resolveModel(id: string = defaultModelId()): Promise<ResolvedModel> {
  const sep = id.indexOf(":");
  const provider = id.slice(0, sep);
  const name = id.slice(sep + 1);
  if (sep < 1 || !PROVIDERS.includes(provider) || !name) throw new Error(`Model id must look like "provider:model", got "${id}"`);
  const endpoint = COMPATIBLE[provider];
  if (endpoint) return resolveCompatible(id, provider, name, endpoint);
  const apiKey = process.env[KEY_ENV[provider as NativeProvider]];
  if (!apiKey) throw unavailable(id, KEY_ENV[provider as NativeProvider]);
  switch (provider as NativeProvider) {
    case "openrouter": {
      const { createOpenRouter } = await import("@openrouter/ai-sdk-provider");
      // usage.include makes OpenRouter report the exact cost of each call (providerMetadata.openrouter.usage.cost).
      return { id, provider, model: createOpenRouter({ apiKey, appName: "Twiggy Genie" })(name, { usage: { include: true } }) };
    }
    case "groq": {
      const { createGroq } = await import("@ai-sdk/groq");
      return { id, provider, model: createGroq({ apiKey })(name) };
    }
    case "anthropic": {
      const { createAnthropic } = await import("@ai-sdk/anthropic");
      return { id, provider, model: createAnthropic({ apiKey })(name) };
    }
    case "openai": {
      const { createOpenAI } = await import("@ai-sdk/openai");
      return { id, provider, model: createOpenAI({ apiKey })(name) };
    }
    case "google": {
      const { createGoogleGenerativeAI } = await import("@ai-sdk/google");
      return { id, provider, model: createGoogleGenerativeAI({ apiKey })(name) };
    }
  }
}
