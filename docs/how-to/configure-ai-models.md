# Configure AI models

Choose which language model powers Genie, add a fallback, and understand what happens when a free quota runs out.

## In this article

- [Prerequisites](#prerequisites)
- [Turn Genie on](#turn-genie-on)
- [Pick a model](#pick-a-model)
- [Add fallback models](#add-fallback-models)
- [What happens when a quota runs out](#what-happens-when-a-quota-runs-out)
- [How Genie saves tokens](#how-genie-saves-tokens)

## Prerequisites

- Twiggy running locally or deployed. See [Run locally](../quickstart/run-locally.md).
- A key from one model provider, or a local Ollama server. The model must support tool calling.

## Turn Genie on

1. Open `.env.local`.
2. Add one key, for example `GROQ_API_KEY=<your key>`.
3. Restart the server. Genie is on.

Supported providers, each enabled by its setting:

| Provider | Setting |
|---|---|
| OpenRouter, Groq, Anthropic, OpenAI, Google | `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY` |
| DeepSeek, Mistral, xAI, Cerebras, Together, Fireworks | `DEEPSEEK_API_KEY`, `MISTRAL_API_KEY`, `XAI_API_KEY`, `CEREBRAS_API_KEY`, `TOGETHER_API_KEY`, `FIREWORKS_API_KEY` |
| A local Ollama server | `OLLAMA_BASE_URL`, for example `http://localhost:11434/v1`. The default model is `qwen3:8b`. |
| Any other OpenAI-compatible server | `OPENAI_COMPATIBLE_BASE_URL`, with `MODEL_ID=custom:<model>`. The key `OPENAI_COMPATIBLE_API_KEY` is optional. |

## Pick a model

By default Genie uses the first provider that has a key. To choose one:

1. Set `MODEL_ID` to `provider:model`, for example `groq:openai/gpt-oss-120b` or `openrouter:anthropic/claude-haiku-5.5`.
2. Restart the server.

A wrong format stops the server at start with the variable's name. To let a client pick other models, list them in `GENIE_ALLOWED_MODELS`, comma-separated.

## Add fallback models

1. Set `GENIE_FALLBACK_MODELS` to a comma-separated list, for example `groq:openai/gpt-oss-20b`.
2. Restart the server.

On Groq's free tier each model has its own 8,000 tokens a minute, so a fallback also makes turns faster. A client that names a model in the chat body is pinned to it, with no fallback.

## What happens when a quota runs out

Each model request goes to the first model in `[MODEL_ID, ...GENIE_FALLBACK_MODELS]` not known to be out of quota.

- **Daily limit hit** (a 429 with `retry-after` over 60 seconds, or a message naming a daily limit): the same request goes to the next model. No tool runs twice, because a 429 carries no output.
- **Per-minute limit hit:** the model is marked cooling until `retry-after` ends, and the request goes to the next ready model at once.
- **All models cooling:** the call waits for the earliest one, but never past the turn's deadline. The chat shows the wait as one status line.
- **Every model out before a turn starts:** `POST /api/chat` answers 429 `LLM_QUOTA_EXHAUSTED` with `Retry-After`. If the quota runs out mid-turn, Genie replies that its free model quota is used up for now.
- **Malformed tool call from Groq:** nothing ran, so the same request is sent again, at most twice per call.

The place, cancel and swap gates still work with an empty quota, because they need no model.

Quota state is a per-instance hint. It is not stored.

## How Genie saves tokens

Groq's free tier admits a request only if its whole prompt fits the minute bucket. So Genie sends less:

- It offers fewer tools per turn. `get_profile` and `view_cart` are never offered, because the turn context already holds the profile and cart.
- It uses shorter tool descriptions.
- It sends smaller tool results to the model. The screen, the trace and outside MCP clients still get the full data.
- It puts text that repeats every turn first, so a provider that caches repeated prefixes can reuse it.

## Next steps

- [Configuration reference](../reference/configuration.md#genies-language-model)
- [Run the evals](run-the-evals.md)
- [Confirmation flow](../concepts/confirmation-flow.md)
