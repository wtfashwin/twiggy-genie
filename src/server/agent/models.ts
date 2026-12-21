import type { LanguageModel } from "ai";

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
  return [...new Set([defaultModelId(), ...extra])];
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
