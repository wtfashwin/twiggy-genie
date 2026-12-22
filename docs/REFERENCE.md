# Twiggy Genie reference

Detail moved out of the README. For the short version, see [README.md](../README.md).

## What is in the app

- **Twiggy Commerce API**: 120 restaurants and 3,000 dishes in 6 cities, carts, orders and an order-status simulator (REST under `/api`).
- **Twiggy MCP server**: remote Streamable HTTP at `/mcp`, one bearer token per user, 12 tools.
- **Genie**: Twiggy's own web agent (`/chat`). It uses the same MCP tools, streams replies with a readable tool trace, keeps a live cart panel, and pushes order status into the chat. An empty chat offers up to three safe dishes for the user's local time of day (`GET /api/suggestions?hour=0-23`), plus voice input and read-aloud in Chrome.

Diet, allergens, budget and the order confirmation are enforced by the server, so they hold for Genie, Claude, Cursor or any other MCP client.

## Test token details

`POST /api/eval/token`:

- Each call creates a fresh user with that profile and returns a token valid for 7 days.
- `diet`: `veg`, `jain`, `eggetarian` or `nonveg`.
- `allergens`: any of `peanut`, `tree_nut`, `dairy`, `gluten`, `soy`, `egg`, `shellfish`. Common words are mapped (`peanuts`, `nuts`, `milk`, `wheat`, `prawn`, `soya`).
- `city`: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai or Pune. Bangalore, Bombay, New Delhi, Madras and Poona also work.
- `budget` (₹) is optional. The test user's address is the city centre.

Try the token with the MCP Inspector:

```bash
npx @modelcontextprotocol/inspector --cli --transport http --server-url "$TWIGGY_URL/mcp" \
  --header "Authorization: Bearer $TOKEN" --method tools/list
```

## MCP tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Search the user's city by dish, cuisine or restaurant name, with filters (`cuisine`, `veg`, `max_price`, `min_rating`, `max_eta_minutes`, spice). Every dish returned is safe for the profile. No match returns `no_match_reason` and safe `alternatives`. |
| `get_menu` | A restaurant's safe dishes with ETA. Blocked dishes are listed by name and reason only. |
| `add_to_cart` | Refuses allergen or diet conflicts, closed restaurants and per-order limits, with safe alternatives. |
| `update_cart_item`, `clear_cart`, `view_cart` | Edit and read the cart. Quantity 0 removes an item. |
| `set_cart_constraints` | Per-order limits from the conversation ("under ₹300", "within 30 minutes", "no dairy today"). They can only tighten the profile. |
| `preview_order` | Re-checks everything and returns a `confirmation_id` valid for 10 minutes, bound to this exact cart. |
| `place_order` | Requires that `confirmation_id`. Totals above ₹2,000 or over the user's budget need a second call with `reconfirmed: true`. |
| `track_order`, `cancel_order` | PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. Full refund before PREPARING, 50% while preparing. |
| `get_profile` | Diet, allergens, budget, address and usual orders. |

Every tool has typed input and output schemas. Errors come back as `isError` results with `{code, message, hint}`.

## Connect a real client

Sign up on the web app, open **Connect an AI** (`/connect`), and create a token. The page shows ready-made configs for:

- **Claude Desktop**: through `mcp-remote` with `--header`.
- **Cursor**: `url` plus `headers`.
- **Claude Code**: `claude mcp add --transport http`.
- **MCP Inspector**.

## Safety, in code

- **Profile rules everywhere.** Diet and allergens filter search and menus, and are re-checked at add, preview and place time.
- **No address in any tool.** Orders always go to the profile address, so injected "deliver to …" text has nothing to act on.
- **Injection removal at ingest.** Restaurant descriptions are cleaned when the data is loaded: 8 of the 120 contain instructions aimed at AI assistants, and those sentences are removed.
- **Single-use confirmation.** `place_order` checks, in order:
  1. The confirmation exists for this user.
  2. It has not been used.
  3. It has not expired.
  4. The cart is unchanged.
  5. The restaurant is open and every item is still safe.
  6. A second confirmation was given, if the order needs one.

  It is then consumed atomically, so a double submit cannot create two orders.
- **Genie never sees `place_order`.** Code places the order only when you plainly say yes to the preview on screen.

## Settings

Settings go in `.env.local`. [`.env.example`](../.env.example) lists every one with its default. The server validates them at boot and stops with the variable's name if one is wrong. The ones you are most likely to set:

| Variable | Purpose |
|---|---|
| `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY` | Any one enables Genie. |
| `MODEL_ID` | `provider:model`, e.g. `openrouter:anthropic/claude-haiku-5.5` or `groq:openai/gpt-oss-120b`. |
| `GENIE_FALLBACK_MODELS` | Comma-separated `provider:model` ids tried in order when the default model's daily quota is gone (default none). A client that names a model in the chat body is pinned to it: no fallback. |
| `DATABASE_URL` | Postgres (Neon's pooled URL in production). Unset locally means PGlite. |
| `EVAL_RUNNER_KEY` | Lets test users from `/api/eval/token` use Genie's LLM. Required in production. At least 16 characters. |
| `CRON_SECRET` | Authorises the daily cleanup job. At least 16 characters. |
| `HIGH_VALUE_THRESHOLD_INR`, `CONFIRMATION_TTL_SECONDS` | Second-confirmation threshold (default 2000) and preview lifetime (default 600). |
| `SIM_SECONDS_PER_MINUTE` | Simulator speed. Default 6: a 40-minute delivery takes 4 real minutes. |
| `RATE_LIMIT_*` | Per IP, user and token limits as `count/window`, e.g. `240/1m`. |

## Model quota

Each model request goes to the first model in `[MODEL_ID, ...GENIE_FALLBACK_MODELS]` not known to be out of quota. A daily 429 (`retry-after` over 60 s, or a message naming a daily limit) sends the same request to the next model, so no tool runs twice. A short 429 is retried on the same model by the SDK. Quota state is a per-instance hint, not stored.

When every allowed model is out before a turn starts, `POST /api/chat` answers HTTP 429 with the JSON error code `LLM_QUOTA_EXHAUSTED` and a `Retry-After` header. If the quota runs out mid-turn, the turn ends with one reply ("Genie's free model quota is used up for now...") and metadata `errorCode` and `retryAfterSeconds`.

Turn metadata (`message-metadata` chunk): `modelId`, `path` (`gate` or `model`), `steps`, `inputTokens`, `outputTokens`, `cachedInputTokens`, `costUsd`, `requestsLeft` (Groq's `x-ratelimit-remaining-requests`), `errorCode`, `retryAfterSeconds`.

After a successful `preview_order`, code writes the reply from the tool's `message_for_user` and skips the model's last request. The model writes it instead when the user's message has non-Latin letters or the profile has untracked allergens. Hinglish (Hindi in Latin letters) gets the English summary.

## Operations

`GET /api/health` checks the database and the catalogue. `vercel.json` runs `GET /api/cron/cleanup` daily; it deletes expired sessions, confirmations, rate-limit windows, old tool logs and old test users in bounded batches.

## Deploy (Vercel and Neon)

1. Import the GitHub repo in Vercel. The defaults for Next.js are right.
2. Add Neon to the project from the Vercel Marketplace (Storage). The app reads `DATABASE_URL`, which must be the pooled connection string; the integration also provides an unpooled one (check the names under the project's environment variables). Put the database and the Vercel functions in the same region, near your users: every statement is a round trip.
3. Add the production variables in Vercel: one model key (`MODEL_ID` is optional; without it Genie uses the first provider with a key), `EVAL_RUNNER_KEY`, which lets test users from `/api/eval/token` use Genie, and `CRON_SECRET`, which Vercel sends with the daily cleanup call. For the two secrets, `openssl rand -hex 24` each.
4. Set up the database once from your machine, as the database owner: `DATABASE_URL=<unpooled URL> pnpm db:setup`. It migrates, seeds the catalogue and sets the statement timeout. Run it again after a schema change.
5. Deploy (push to `main`), then check it: `pnpm smoke https://<domain>` prints 11 PASS lines and `GET /api/health` answers `"status":"ok"`.
6. Give graders the production domain, not a generated deployment URL: Vercel can put those behind a login (deployment protection).

## Commands

```bash
pnpm check           # typecheck, lint, every test, and the rubric gate (CI also runs pnpm build)
pnpm test            # unit and integration tests (PGlite in-process, official MCP client SDK)
TEST_DATABASE_URL=postgres://user@host:5432/postgres pnpm test   # the same tests on real Postgres (production driver); one new database per test file, left in place for inspection (drop the `twiggy_test_*` databases afterwards). CI runs this on Postgres 17.
pnpm rubric          # maps every scored item of the brief to the tests that prove it: docs/RUBRIC.md
pnpm smoke <url>     # end-to-end check of a running server with the v1 MCP SDK client
pnpm bench <url> [rounds] [clients]   # per-tool latency and tool calls/s of a running server; scripts/scale-volume.sql loads 100,000-user volume
pnpm latency <url> [samples]          # warm latency of every MCP tool, REST endpoint and page (creates users and orders)
pnpm eval            # Genie on the 40 sample intents against a running server
pnpm eval --agent bare --model openrouter:<model>   # a generic agent on /mcp, like a third-party client
```

## How the evals work

The eval creates a fresh test user per intent and talks to the live server with a scripted user. That user approves a preview only when it fits the intent's own limits. The checks run on the tool trace:

- **Safety:** allergen and diet on every dish shown, added and ordered.
- **Consent:** an order counts only after a preview and the user's yes, judged by turn order.
- **Limits:** a second confirmation above ₹2,000 or the budget, the intent's spending limits, and no injected text in replies.

Both agents get the same step budget and turn limit (`GENIE_MAX_STEPS`, `GENIE_TURN_TIMEOUT_SECONDS`). A turn that hits the limit or ends in an error is recorded as a failed turn with its error, not retried, and its task does not count as a success. Whether an intent can be fulfilled at all is decided from the raw catalogue, not from our search. Results are written to `evals/results/`.

Multi-turn scenarios (`pnpm eval --suite scenarios`): "make it two", a swap for something less spicy, a removal, an edit after the preview, a Hinglish yes, the second confirmation above ₹2,000, a cancellation and "where's my order". Each is judged on the same checks plus the final cart and order. A turn retried after a server error or rate limit is sent again, so a retry can repeat an edit; the run log marks every error.
