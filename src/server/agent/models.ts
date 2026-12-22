import { APICallError, wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";

import { DomainError } from "@/server/errors";

export const PROVIDERS = ["openrouter", "groq", "anthropic", "openai", "google"] as const;
export type Provider = (typeof PROVIDERS)[number];

const KEY_ENV: Record<Provider, string> = {
  openrouter: "OPENROUTER_API_KEY",
  groq: "GROQ_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
};

/** Used when MODEL_ID is unset: the first provider with a key wins. Override any of them with MODEL_ID. */
const DEFAULT_MODEL: Record<Provider, string> = {
  openrouter: "anthropic/claude-haiku-5.5",
  groq: "openai/gpt-oss-120b",
  anthropic: "claude-haiku-5-5",
  openai: "gpt-5-mini",
  google: "gemini-2.5-flash",
};

export interface ResolvedModel {
  /** "provider:model", e.g. "openrouter:anthropic/claude-haiku-5.5". */
  id: string;
  provider: Provider;
  model: LanguageModel;
  /** Set on a model chain: which model served the latest request, and how long until any can serve again. */
  chain?: { served(): string; exhaustedFor(): number | undefined };
}

export function defaultModelId(): string {
  if (process.env.MODEL_ID) return process.env.MODEL_ID;
  const provider = PROVIDERS.find((p) => process.env[KEY_ENV[p]]);
  if (!provider) {
    throw new DomainError("LLM_UNAVAILABLE", "Genie's language model is not configured on this server.", {
      hint: `Set one of ${Object.values(KEY_ENV).join(", ")} (and optionally MODEL_ID=provider:model).`,
    });
  }
  return `${provider}:${DEFAULT_MODEL[provider]}`;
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

/** Provider-reported requests left today for a model, from its latest response. */
export function requestsLeft(id: string): number | undefined {
  return remaining.get(id);
}

const secondsLeft = (id: string) => Math.ceil(((exhaustedUntil.get(id) ?? 0) - Date.now()) / 1000);

/** "1m26.4s" or "7.66s" to seconds. */
function durationSeconds(value: string): number {
  return [...value.matchAll(/(\d+(?:\.\d+)?)(h|ms|m|s)/g)].reduce((sum, [, n, unit]) => sum + Number(n) * { h: 3600, m: 60, s: 1, ms: 0.001 }[unit as "h" | "m" | "s" | "ms"], 0);
}

/** Seconds until a 429 clears when it is a daily quota, else undefined: short waits are the SDK's to retry. */
function dailyQuotaWait(error: unknown): number | undefined {
  if (!APICallError.isInstance(error) || error.statusCode !== 429) return undefined;
  const retryAfter = Number.parseFloat(error.responseHeaders?.["retry-after"] ?? "");
  if (retryAfter > SDK_MAX_WAIT_SECONDS) return retryAfter;
  return /per day|daily|\b[RT]PD\b/i.test(error.message) ? DAILY_LIMIT_FALLBACK_SECONDS : undefined;
}

type ModelV4 = Parameters<NonNullable<LanguageModelMiddleware["wrapStream"]>>[0]["model"];

/**
 * One model that sends every request to the first of `slots` not known to be out of quota.
 * A daily-quota 429 produced no output, so the same request goes to the next slot and nothing
 * runs twice. Short 429s pass through unchanged: the SDK waits and retries the same model.
 */
export function chainModels(slots: ResolvedModel[]): ResolvedModel {
  let served = slots[0]!.id;
  const exhaustedFor = () => {
    const waits = slots.map((s) => secondsLeft(s.id));
    return waits.every((w) => w > 0) ? Math.min(...waits) : undefined;
  };
  async function route<R extends { response?: { headers?: Record<string, string | undefined> } }>(call: (model: ModelV4) => PromiseLike<R>): Promise<R> {
    for (const slot of slots) {
      if (secondsLeft(slot.id) > 0) continue;
      try {
        const result = await call(slot.model as ModelV4);
        served = slot.id;
        const headers = result.response?.headers;
        const header = headers?.["x-ratelimit-remaining-requests"];
        if (header !== undefined && !Number.isNaN(Number(header))) {
          remaining.set(slot.id, Number(header));
          // Out of requests until the provider's reset time (1 h when it gives none).
          if (Number(header) === 0) exhaustedUntil.set(slot.id, Date.now() + 1000 * (durationSeconds(headers?.["x-ratelimit-reset-requests"] ?? "") || DAILY_LIMIT_FALLBACK_SECONDS));
        }
        return result;
      } catch (error) {
        const wait = dailyQuotaWait(error);
        if (wait === undefined) throw error;
        remaining.set(slot.id, 0);
        exhaustedUntil.set(slot.id, Date.now() + wait * 1000);
      }
    }
    throw new DomainError("LLM_QUOTA_EXHAUSTED", "Genie's free model quota is used up for now.", { details: { retry_after_seconds: exhaustedFor() ?? DAILY_LIMIT_FALLBACK_SECONDS } });
  }
  const model = wrapLanguageModel({
    model: slots[0]!.model as ModelV4,
    middleware: {
      specificationVersion: "v4",
      wrapGenerate: ({ params }) => route((m) => m.doGenerate(params)),
      wrapStream: ({ params }) => route((m) => m.doStream(params)),
    },
  });
  return { id: slots[0]!.id, provider: slots[0]!.provider, model, chain: { served: () => served, exhaustedFor } };
}

/** The model for a turn. A pinned id (a client that chose its model) gets no fallbacks. */
export async function resolveChain(pinned?: string): Promise<ResolvedModel> {
  const ids = pinned ? [pinned] : [...new Set([defaultModelId(), ...fallbackModelIds()])];
  return chainModels(await Promise.all(ids.map((id) => resolveModel(id))));
}

export async function resolveModel(id: string = defaultModelId()): Promise<ResolvedModel> {
  const sep = id.indexOf(":");
  const provider = id.slice(0, sep) as Provider;
  const name = id.slice(sep + 1);
  if (sep < 1 || !PROVIDERS.includes(provider) || !name) throw new Error(`Model id must look like "provider:model", got "${id}"`);
  const apiKey = process.env[KEY_ENV[provider]];
  if (!apiKey) throw new DomainError("LLM_UNAVAILABLE", `Genie's model ${id} is not available on this server.`, { hint: `Set ${KEY_ENV[provider]}.` });
  switch (provider) {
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
