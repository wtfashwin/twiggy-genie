# Configuration reference

Every setting is an environment variable. This page lists each one with its default and allowed range.

## In this article

- [How settings work](#how-settings-work)
- [Database](#database)
- [Genie's language model](#genies-language-model)
- [Bot check and network](#bot-check-and-network)
- [Secrets](#secrets)
- [Business rules](#business-rules)
- [Order simulator and live tracking](#order-simulator-and-live-tracking)
- [Sessions and tokens](#sessions-and-tokens)
- [Rate limits](#rate-limits)
- [Group orders](#group-orders)
- [Location](#location)
- [Telemetry and retention](#telemetry-and-retention)

## How settings work

- Put settings in `.env.local` for development. [`.env.example`](../../.env.example) lists all of them. A test keeps that file and the code in step.
- Every variable is optional unless marked required. An unset or empty variable takes the default.
- The server checks every setting when it starts. A bad value stops the start with the variable's name. The `DATABASE_URL` error never prints its value, because it holds a password.
- A rate limit is written `<count>/<window>`. The window unit is `s`, `m`, `h` or `d`. For example, `240/1m` is 240 per minute.

## Database

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | unset | Required in production and on Vercel. Must start with `postgres://` or `postgresql://` there. Use Neon's pooled connection string (the host contains `-pooler`). Unset in development means embedded PGlite under `.data/pglite`, migrated and seeded on first use. `pglite://` is also accepted off Vercel. |
| `DATABASE_POOL_MAX` | 5 | Connections per server instance (1 to 100). |
| `DATABASE_IDLE_TIMEOUT_MS` | 10000 | 1,000 to 600,000. |
| `DATABASE_CONNECT_TIMEOUT_MS` | 5000 | 500 to 60,000. |
| `DATABASE_STATEMENT_TIMEOUT_MS` | 15000 | Longest one statement may run, lock waits included. 1,000 to 600,000. `pnpm db:setup` sets it on the database. Connections opened afterwards use it. |
| `TWIGGY_DB_PORT` | 5433 | Host port of the Docker database. Binds `127.0.0.1` only. |
| `TWIGGY_APP_PORT` | 3200 | Host port of the Docker app. Binds `127.0.0.1` only. |

The first config load logs one warning if a Neon host has no `-pooler` in its name.

## Genie's language model

Any one key turns Genie on. See [Configure AI models](../how-to/configure-ai-models.md).

| Variable | Default | Meaning |
|---|---|---|
| `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY` | unset | Hosted providers, each enabled by its key. |
| `DEEPSEEK_API_KEY`, `MISTRAL_API_KEY`, `XAI_API_KEY`, `CEREBRAS_API_KEY`, `TOGETHER_API_KEY`, `FIREWORKS_API_KEY` | unset | More hosted providers, each enabled by its key. |
| `OLLAMA_BASE_URL` | unset | A local Ollama server's OpenAI-compatible URL, for example `http://localhost:11434/v1`. The default Ollama model is `qwen3:8b`. |
| `OPENAI_COMPATIBLE_BASE_URL` | unset | Any other OpenAI-compatible server (vLLM, LM Studio and so on). Use `MODEL_ID=custom:<model>`. |
| `OPENAI_COMPATIBLE_API_KEY` | unset | Optional key for that server. |
| `MODEL_ID` | first provider with a key | `provider:model`, for example `groq:openai/gpt-oss-120b`. |
| `GENIE_ALLOWED_MODELS` | unset | Extra `provider:model` ids a client may pick, comma-separated. |
| `GENIE_FALLBACK_MODELS` | none (`.env.example` sets `groq:openai/gpt-oss-20b`) | Comma-separated `provider:model` ids tried in order when the default model's daily quota is gone or its per-minute bucket is empty. |
| `GENIE_MAX_STEPS` | 10 | Tool steps per turn. 2 to 50. |
| `GENIE_MAX_HISTORY_MESSAGES` | 40 | Messages sent to the model. 4 to 400. |
| `GENIE_TURN_TIMEOUT_SECONDS` | 90 | A turn not finished by then ends with a clear message. 10 to 110. |

## Bot check and network

| Variable | Default | Meaning |
|---|---|---|
| `BOT_CHECK` | `auto` | `auto`, `on` or `off`. Whether sign-up and login ask Vercel BotID if the caller is a person. `auto` means on only when `VERCEL` is exactly `1`. |
| `TRUST_PROXY` | `0` | `0` or `1`. Set `1` only behind a reverse proxy you control that sets `x-real-ip` or appends to `x-forwarded-for`. On Vercel the platform header is always used and this is ignored. |
| `PUBLIC_URL` | empty | The site's own address as `http(s)://host` with no path. `/llms.txt`, `robots.txt` and the sitemap print it. Empty means it is worked out from the request. |

## Secrets

Each must be at least 16 characters.

| Variable | Meaning |
|---|---|
| `EVAL_RUNNER_KEY` | Lets test users from `/api/eval/token` use Genie. The eval runner sends it as `x-eval-key`. The app starts without it, but then test users can use Genie only in local development. Docker Compose requires it. |
| `CRON_SECRET` | Vercel Cron sends it to `/api/cron/cleanup`. |
| `ADMIN_KEY` | Turns on `POST /api/admin/stock`. Sent as `x-admin-key`. Unset means that route is 404. |

## Business rules

Defaults are the brief's.

| Variable | Default | Range | Meaning |
|---|---|---|---|
| `HIGH_VALUE_THRESHOLD_INR` | 2000 | 1 to 10,000,000 | A total above this needs a second confirmation. |
| `CONFIRMATION_TTL_SECONDS` | 600 | 30 to 86,400 | How long a preview's confirmation id lives. |
| `MAX_QTY_PER_LINE` | 50 | 1 to 1,000 | Most of one dish in a cart. |
| `DELIVERY_RADIUS_KM` | 15 | 0.5 to 100 | Delivery radius around a restaurant. |
| `TRAVEL_MINUTES_PER_KM` | 3 | 0.1 to 30 | Travel minutes per km. |

## Order simulator and live tracking

| Variable | Default | Range | Meaning |
|---|---|---|---|
| `SIM_SECONDS_PER_MINUTE` | 6 | 0.01 to 60 | Real seconds per simulated minute. 6 plays a 40-minute delivery in 4 minutes. |
| `TRACKING_RECHECK_SECONDS` | 5 | 1 to 60 | How often the status stream re-reads the order. |
| `TRACKING_STREAM_SECONDS` | 50 | 5 to 55 | How long one status stream stays open. |
| `NEXT_PUBLIC_CART_POLL_SECONDS` | 5 | | How often the chat's cart panel refreshes. |

## Sessions and tokens

| Variable | Default | Range | Meaning |
|---|---|---|---|
| `SESSION_TTL_DAYS` | 30 | 1 to 365 | Web session lifetime. |
| `EVAL_TOKEN_TTL_DAYS` | 7 | 1 to 90 | Test token lifetime. |
| `SESSIONS_MAX_PER_USER` | 10 | 1 to 1,000 | Web sessions kept per user. |
| `API_TOKENS_MAX_ACTIVE` | 20 | 1 to 1,000 | Active API tokens per user. |
| `TOKEN_CACHE_TTL_SECONDS` | 60 | 0 to 3,600 | How long a good token check is remembered per instance. 0 turns it off. A revoke takes effect within this time. |
| `TOKEN_CACHE_MAX_ENTRIES` | 10000 | 100 to 1,000,000 | Most tokens remembered. |

## Rate limits

| Variable | Default | Counts |
|---|---|---|
| `RATE_LIMIT_SIGNUP_IP` | 10/1m | Sign-ups per IP |
| `RATE_LIMIT_SIGNUP_EMAIL` | 5/1h | Sign-ups per email, from any IP |
| `RATE_LIMIT_LOGIN_IP` | 30/1m | Logins per IP |
| `RATE_LIMIT_LOGIN_EMAIL` | 10/10m | Logins per email and IP. Per email across all IPs it is 5 times this. |
| `RATE_LIMIT_EVAL_TOKEN_IP` | 120/1m | Test tokens per IP |
| `RATE_LIMIT_ADMIN_IP` | 30/1m | Admin stock calls per IP, before the key is checked |
| `RATE_LIMIT_MCP_TOKEN` | 240/1m | MCP calls per token |
| `RATE_LIMIT_CHAT_USER` | 40/10m | Chat turns per user |
| `RATE_LIMIT_CHAT_GLOBAL` | 1500/1h | Chat turns in total |
| `RATE_LIMIT_SEARCH_INDEX_USER` | 30/1m | Typing-help list loads per user |
| `RATE_LIMIT_LOCATION_SEARCH_USER` | 10/1m | Place searches per user |
| `RATE_LIMIT_LOCATION_SEARCH_GLOBAL` | 60/1m | Place searches that need a provider call. Cached answers do not count. |
| `RATE_LIMIT_LOCATION_RESOLVE` | 30/1m | Location checks per user |
| `RATE_LIMIT_PASSWORD_CHANGE_USER` | 5/1h | Password changes per user (every attempt that passes validation) |
| `RATE_LIMIT_LOGOUT_ALL_USER` | 10/1h | Log out everywhere, per user |
| `RATE_LIMIT_GROUP_JOIN_USER` | 20/10m | Group joins per user |
| `RATE_LIMIT_GROUP_JOIN_IP` | 60/10m | Group joins per IP |
| `RATE_LIMIT_GROUP_WRITE_USER` | 20/10m | Group changes per user |

Email check at sign-up:

| Variable | Default | Range | Meaning |
|---|---|---|---|
| `EMAIL_DNS_TIMEOUT_MS` | 1500 | 100 to 10,000 | How long sign-up waits for the mail-server check. A slow or failing DNS server never blocks sign-up. |
| `EMAIL_DNS_CACHE_TTL_S` | 3600 | 0 to 86,400 | Seconds a definite answer is remembered. |
| `EMAIL_DNS_CACHE_MAX` | 1000 | 1 to 100,000 | Domains remembered. |

## Group orders

| Variable | Default | Range | Meaning |
|---|---|---|---|
| `GROUP_LINK_TTL_MINUTES` | 120 | 1 to 1,440 | Minutes a group link stays valid. |
| `GROUP_MAX_MEMBERS` | 6 | 2 to 10 | People in one group, host included. |

## Location

| Variable | Default | Range | Meaning |
|---|---|---|---|
| `H3_CELL_RES` | 8 | 6 to 9 | H3 resolution of the cell stored on a profile. Res 8 is about 0.9 km across. |
| `H3_POD_RES` | 7 | 5 to 9 | Resolution of a pod. Must not be finer than `H3_CELL_RES`. |
| `GEOCODER_URL` | `https://photon.komoot.io/api/` | https URL or `off` | Place search endpoint (Photon, OpenStreetMap data). `off` turns place search off. The host is never taken from a request. |
| `GEOCODER_USER_AGENT` | `twiggy-genie` | 1 to 100 characters | Sent with every place search. Keep it generic. |
| `GEOCODER_TIMEOUT_MS` | 2500 | 200 to 10,000 | How long one place search may take. |
| `GEOCODER_CACHE_TTL_S` | 86400 | 0 to 2,592,000 | How long a place search answer is remembered. |
| `GEOCODER_NEG_CACHE_TTL_S` | 600 | 0 to 86,400 | How long an empty answer is remembered. A provider failure is never remembered. |

## Telemetry and retention

The daily cleanup job uses these.

| Variable | Default | Range | Meaning |
|---|---|---|---|
| `TOOL_LOG_SAMPLE_RATE` | 1 | 0 to 1 | Share of tool calls logged. |
| `RETENTION_TOOL_CALLS_DAYS` | 30 | 1 to 3,650 | Keep tool logs this long. |
| `RETENTION_CONFIRMATIONS_DAYS` | 7 | 1 to 365 | Keep confirmations this long. |
| `RETENTION_EVAL_USERS_DAYS` | 14 | 1 to 365 | Keep test users this long. A test user in an open group is kept while the group is open. |
| `CLEANUP_BATCH_SIZE` | 5000 | 100 to 100,000 | Rows deleted per batch. |

## Next steps

- [Deploy to Vercel and Neon](../how-to/deploy-to-vercel-and-neon.md)
- [Run with Docker](../how-to/run-with-docker.md)
- [Limits and errors](limits-and-errors.md)
