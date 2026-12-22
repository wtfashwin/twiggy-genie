# Twiggy Genie reference

Settings, tools, limits and other detail. The short version is in [README.md](../README.md).

## What is in the app

- **Twiggy Commerce API**: 120 restaurants and 3,000 dishes in 6 cities, carts, orders and an order-status simulator (REST under `/api`).
- **Twiggy MCP server**: remote Streamable HTTP at `/mcp`, one bearer token per user, 13 tools.
- **Genie**: Twiggy's own web agent (`/chat`). It uses the same MCP tools, streams replies with a readable tool trace, keeps a live cart panel, and pushes order status into the chat. An empty chat offers up to three safe dishes for the India time of day and the city's weather (`GET /api/suggestions`; a client-sent `hour` is ignored), with the reason (for example "Rainy in Mumbai") shown above the starter chips, plus voice input and read-aloud in Chrome.

Diet, allergens, budget and the order confirmation are enforced by the server, so they hold for Genie, Claude, Cursor or any other MCP client.

## Test token details

`POST /api/eval/token`:

- Each call creates a fresh user with that profile and returns a token valid for 7 days.
- `diet`: `veg`, `jain`, `eggetarian` or `nonveg`.
- `allergens`: any of `peanut`, `tree_nut`, `dairy`, `gluten`, `soy`, `egg`, `shellfish`. Common words are mapped (`peanuts`, `nuts`, `milk`, `wheat`, `prawn`, `soya`).
- `city`: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai or Pune. Bangalore, Bombay, New Delhi, Madras and Poona also work.
- `budget` (₹) is optional. The test user's address is the city centre.

The endpoint accepts loose input, so spelling rarely fails a grader's profile (`EvalProfileInput` and `normalizeProfile` in `src/server/services/users.ts`):

- **Budget:** a number or a numeric string. It is rounded to whole rupees. Zero, negative, empty or missing means no budget. Values above ₹1,000,000 are clamped to ₹1,000,000. A non-numeric string is `INVALID_INPUT`.
- **Allergens:** an array, a comma-separated string, `null` or missing. `null` entries inside an array are ignored. A word Twiggy does not track (for example `mustard`) is not rejected. It is stored as an untracked allergen. The data has no tag for it, so the server matches it against dish names only: a dish whose name mentions it (for example Fish Fry for `fish`) is hidden from search and menus and refused by the cart, and Genie is told to say that other dishes may still contain it.
- **City:** `null` or missing means Bengaluru. An unknown city is `INVALID_INPUT` with the list of supported cities.
- **Diet** has no default: an unknown value is `INVALID_INPUT`.
- The caller is limited per IP (`RATE_LIMIT_EVAL_TOKEN_IP`, default 120 per minute; see "Limits and HTTP hardening"), and the body is capped at 1 MiB.

Try the token with the MCP Inspector:

```bash
npx @modelcontextprotocol/inspector --cli --transport http --server-url "$TWIGGY_URL/mcp" \
  --header "Authorization: Bearer $TOKEN" --method tools/list
```

## MCP tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Search the user's city by dish, cuisine or restaurant name, with filters (`cuisine`, `veg`, `max_price`, `min_rating`, `max_eta_minutes`, spice). Every dish returned is safe for the profile. No match returns `no_match_reason` and safe `alternatives`. |
| `get_menu` | A restaurant's safe dishes with ETA, each with a boolean `sold_out`. Sold-out dishes are listed but cannot be ordered. Blocked dishes are listed by name and reason only. |
| `add_to_cart` | Refuses allergen or diet conflicts, closed restaurants, sold-out dishes (`OUT_OF_STOCK`) and per-order limits, with safe alternatives. `replace_cart: true` empties a cart from another restaurant first, in the same transaction; a refusal rolls that back. |
| `update_cart_item`, `clear_cart`, `view_cart` | Edit and read the cart. Quantity 0 removes an item. Raising the quantity of a sold-out dish returns `OUT_OF_STOCK`; lowering it or removing it always works. `view_cart` lists a sold-out item in `notes`. |
| `set_cart_constraints` | Per-order limits from the conversation ("under ₹300", "within 30 minutes", "no dairy today"). They can only tighten the profile. |
| `preview_order` | Re-checks everything and returns a `confirmation_id` valid for 10 minutes, bound to this exact cart. |
| `place_order` | Requires that `confirmation_id`. Totals above ₹2,000 or over the user's budget need a second call with `reconfirmed: true`. The description, the `RECONFIRMATION_REQUIRED` message and hint, and the preview's `next_step` all open with the same instruction: stop, ask the user to confirm the amount, and set `reconfirmed` only after they say yes. |
| `track_order`, `cancel_order` | PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. Full refund before PREPARING, 50% while preparing. External MCP clients get a single-call `cancel_order`; Genie's model gets a version that only asks (see "Genie turns"). |
| `suggest_dishes` | Read-only, no input. Up to three dishes that are safe for the user, open, within the delivery radius and within the user's budget and this cart's limits, for the India meal and the city's weather (see "Suggestions"). Returns `meal`, `dishes` (each a dish card plus `restaurant_id` and `restaurant_name`) and an optional `reason`. |
| `get_profile` | Diet, allergens, budget, address, usual orders (see "Usual orders") and recent orders. |

Every tool has typed input and output schemas. A failure inside a tool comes back as an `isError` result whose text is JSON `{"error": {code, message, hint}}`. `INVALID_INPUT` is used for input the schema accepts but the domain refuses, such as an allergen Twiggy does not track in `set_cart_constraints`. Input that fails the schema itself (wrong type, missing field, a `confirmation_id` that is empty after trimming, over 80 characters) is rejected by the MCP SDK before our code runs. It also returns `isError: true`, but the text is plain: `Input validation error: Invalid arguments for tool <name>: ...`, with no `code` or `hint`. We could not change that shape without overriding a private SDK method, so clients should treat any `isError` result as a refusal and read its text. The advertised input schemas have plain optional fields and no `null` (some clients, such as Gemini function declarations, accept one `type` only). The server still treats `null` for an optional argument as "not given": `serveMcp` (`src/server/mcp/handler.ts`) drops null-valued top-level arguments of `tools/call` messages before the SDK validates them, because gpt-oss sends `null` for fields it does not use. A required field set to `null` is therefore missing and is rejected.

### What tool output never contains

- **Restaurant descriptions.** They are third-party text and the way an injection would reach a model. The MCP output schemas omit `description` and `content_warning`, and every result is parsed through its schema, so no tool can return one (`OMIT_TEXT` in `src/server/mcp/server.ts`). REST and the web pages still show the cleaned text.
- **Odd names.** At catalogue load, a restaurant or dish name longer than 60 characters, or with a character outside letters, digits, space and `' & . , ( ) - /`, is replaced by `Restaurant R###` or `Dish D####` and logged once (`safeName` in `src/core/sanitize.ts`, `cleanName` in `src/server/services/catalogue.ts`). A name that trips an injection pattern is replaced the same way.
- **An address.** No tool takes or returns a free address; orders go to the profile address.

## Connect a real client

Sign up on the web app, open **Connect an AI** (`/connect`), and create a token. The page shows ready-made configs for:

- **Claude Desktop**: through `mcp-remote` with `--header`.
- **Cursor**: `url` plus `headers`.
- **Claude Code**: `claude mcp add --transport http`.
- **MCP Inspector**.

## Safety, in code

- **Profile rules everywhere.** Diet and allergens filter search and menus, and are re-checked at add, preview and place time.
- **Untracked allergens.** An allergen outside the seven the dataset tracks (for example `mushroom`) is matched against dish names as a whole word, case-insensitive, with a simple plural, and with spaces, hyphens and underscores treated alike. A matching dish is hidden from search and menus, refused by `add_to_cart` and `update_cart_item` (when the quantity grows) with `ALLERGEN_CONFLICT`, and blocks `preview_order`. Dishes whose names do not say it can still contain the allergen, so `get_profile` and `preview_order` keep warning the user.
- **No address in any tool.** Orders always go to the profile address, so injected "deliver to …" text has nothing to act on.
- **Injection removal at ingest.** Restaurant descriptions are cleaned when the data is loaded: 8 of the 120 contain instructions aimed at AI assistants, and those sentences are removed.
- **Single-use confirmation.** `place_order` checks, in order:
  1. The confirmation exists for this user.
  2. It has not been used.
  3. It has not expired.
  4. The cart is unchanged.
  5. The restaurant is open and every item is still safe and in stock.
  6. A second confirmation was given, if the order needs one.

  It is then consumed atomically, so a double submit cannot create two orders.
- **Genie never sees `place_order`.** Code places the order only when you plainly say yes to the preview on screen.
- **A newer preview voids older confirmations.** `preview_order` marks every unused confirmation of the user as used, in the same transaction that creates the new one. Placing with an older id returns `CONFIRMATION_EXPIRED` ("A newer preview replaced this confirmation..."). Only the summary the user last saw can place an order. A preview that fails (for example `CART_EMPTY`) voids nothing.
- **Concurrent `place_order` calls create one order.** `place_order` takes the cart row lock first, then locks the confirmation row (`SELECT ... FOR UPDATE`), the same order as `preview_order`, so two requests cannot deadlock. The final update only succeeds while `used_at IS NULL`. In a test, five parallel calls with one confirmation make exactly one order; the others get `CONFIRMATION_USED` or `CART_CHANGED`.
- **Cancelling goes through code too.** Genie's model cannot cancel an order: see "Genie turns".

## Settings

Settings go in `.env.local`. [`.env.example`](../.env.example) lists every one with its default. The server validates them at boot and stops with the variable's name if one is wrong. The ones you are most likely to set:

| Variable | Purpose |
|---|---|
| `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY` | Any one enables Genie. |
| `MODEL_ID` | `provider:model`, e.g. `openrouter:anthropic/claude-haiku-5.5` or `groq:openai/gpt-oss-120b`. |
| `GENIE_FALLBACK_MODELS` | Comma-separated `provider:model` ids tried in order when the default model's daily quota is gone or its per-minute bucket is empty (default none; recommended on Groq: `groq:openai/gpt-oss-20b`). A client that names a model in the chat body is pinned to it: no fallback. |
| `DATABASE_URL` | Postgres (Neon's pooled URL in production). Unset locally means PGlite. Boot rules below. |
| `TRUST_PROXY` | `0` (default) or `1`. Set `1` only behind a reverse proxy you control (see "Limits and HTTP hardening"). |
| `EVAL_RUNNER_KEY` | Lets test users from `/api/eval/token` use Genie's LLM. Required in production. At least 16 characters. |
| `CRON_SECRET` | Authorises the daily cleanup job. At least 16 characters. |
| `ADMIN_KEY` | Turns on `POST /api/admin/stock` (see "Stock"). At least 16 characters. Unset: that route is 404. |
| `HIGH_VALUE_THRESHOLD_INR`, `CONFIRMATION_TTL_SECONDS` | Second-confirmation threshold (default 2000) and preview lifetime (default 600). |
| `SIM_SECONDS_PER_MINUTE` | Simulator speed. Default 6: a 40-minute delivery takes 4 real minutes. |
| `RATE_LIMIT_*` | Per IP, user and token limits as `count/window`, e.g. `240/1m`. Defaults: signup 10/1m per IP, login 30/1m per IP and 10/10m per email, eval token 120/1m per IP, admin 30/1m per IP (`RATE_LIMIT_ADMIN_IP`), MCP 240/1m per token, chat 40/10m per user and 1500/1h in total, search index 30/1m per user (`RATE_LIMIT_SEARCH_INDEX_USER`). |

`DATABASE_URL` is checked at boot (`src/server/config.ts`). When set, it must parse as a URL starting with `postgres://`, `postgresql://` or `pglite://`. On Vercel (`VERCEL` set) it is required and must be `postgres` or `postgresql`, because PGlite cannot persist on serverless. The error names `DATABASE_URL` and never prints its value, which holds the password. The first config load logs one warning if a Postgres host has no `-pooler` in its name (Neon's direct host runs out of connections under serverless fan-out).

## Limits and HTTP hardening

- **Per-IP limits and `TRUST_PROXY`.** Headers such as `x-forwarded-for` are client-controlled, so `clientIp` (`src/server/http.ts`) trusts them only where a proxy we control sets them. On Vercel it uses the last entry of `x-vercel-forwarded-for`. Elsewhere, with `TRUST_PROXY=1`, it uses `x-real-ip`, else the last entry of `x-forwarded-for` (the one the proxy appended; the first is client-set). With `TRUST_PROXY=0` every caller shares one bucket named `local`, which a spoofed header cannot escape. The cost is that behind a proxy without `TRUST_PROXY=1` all users share one limit: in production off Vercel the server logs a warning once. The same applies to a local eval run: its token requests all land in the `local` bucket, so a run that mints more than `RATE_LIMIT_EVAL_TOKEN_IP` tokens a minute (default 120) needs a higher value.
- **Login.** `POST /api/auth/login` checks three counters before it looks at the password: per IP (`RATE_LIMIT_LOGIN_IP`), per email and IP together (`RATE_LIMIT_LOGIN_EMAIL`), and per email across all IPs at five times that limit. The email is hashed in the key. A stranger therefore cannot use up a victim's budget from another address, and distributed guessing is still capped. A refusal is HTTP 429 `RATE_LIMITED` with `Retry-After`.
- **Counter type.** Every limit is a sliding-window counter: the previous window's count, weighted by how much of it still overlaps, plus the current count. `Retry-After` is the time until the count would fit again (`hitRateLimit` in `src/server/services/telemetry.ts`).
- **Cookie writes.** A session-cookie request that changes data must come from our own origin: `sec-fetch-site` must be same-origin (or none), and a present `Origin` must match the host (`sameOrigin` in `src/server/services/auth.ts`). Bearer-token calls do not use cookies, so they skip this check.
- **Body size.** `readJson` rejects a body over 1 MiB (`MAX_BODY_BYTES`): first by `content-length`, then by counting bytes as they stream in. The answer is HTTP 413 `PAYLOAD_TOO_LARGE`. `/mcp` refuses a declared oversize body before authentication, and wraps a body without `content-length` in a counting stream, so a chunked upload is cut off too.
- **HSTS.** Every path sends `Strict-Transport-Security: max-age=63072000; includeSubDomains` (`next.config.ts`). There is no Content-Security-Policy: Next.js injects inline scripts, so a safe policy needs per-request nonces, which are not built.
- **CORS.** Only `/mcp` sends CORS headers: any origin (`*`), methods `GET, POST, DELETE, OPTIONS`, and exposed headers `mcp-session-id`, `mcp-protocol-version`, `www-authenticate` and `retry-after`. That is safe because `/mcp` takes a bearer token, never cookies. The REST routes send no CORS headers, so browsers keep them same-origin.
- **Logging.** `tool_calls.args` stores raw tool arguments. No current tool takes a token, password, email or address as input, and the bearer token is never logged (the row holds the user id and the token's id). A future tool with such an argument would need redaction first.

## Genie turns

How `genieTurn` (`src/server/agent/genie.ts`) behaves.

**Prompt layout and cache.** The text that is the same for every user and every turn comes first: the instructions (`genieInstructions`, memoised per threshold in `src/server/agent/policy.ts`) and the tool definitions. The per-turn facts (profile, India time of day, cart, pending preview, how many questions were asked) go in a `<twiggy_context>` block at the start of the newest user message only (`turnContext`). Older messages are sent unchanged, so the whole prefix repeats byte for byte across turns. The code sets no cache marker: it depends on the provider caching a repeated prefix by itself. A cache hit shows as `cachedInputTokens` in the turn metadata. On Groq's free tier hits vary. Measured on 2026-12-22: two identical 2,180-token probe prompts reported no cached tokens, while the 19-task eval run that day had 73,216 of 166,449 input tokens (44%) cached. The token diet below saves tokens on every request; the layout makes the cache hits possible at no cost. A user cannot forge the block: the tag is broken in every text they wrote.

**Token diet** (`src/server/agent/diet.ts`). Groq's free tier gives each model 8,000 tokens a minute as a bucket that refills at about 133 tokens a second, and admits a request only if its whole prompt fits. Tool definitions and earlier tool results are re-sent on every step, so the model gets less of both. The UI, the trace and external MCP clients still get the full data.
- **Fewer tools per turn.** `selectModelTools` never offers `get_profile` or `view_cart`: the turn context carries the profile, usuals and cart, and cart tools return the cart. `track_order` and `cancel_order` are offered only when the user has an order that is not delivered or cancelled (`listOrders(userId, 1)`), or when the message asks about an order. `suggest_dishes` is offered only when the message asks for a suggestion. Tool names the module does not know pass through.
- **Shorter definitions.** `compactTool` gives each tool a short description, keeping every rule the model acts on (spicy is 3 or more, mild is 2 or less, ETA is prep plus travel, the server enforces diet and allergens). It drops parameter descriptions except the few that carry a rule or a list of values. Types, enums, bounds and required lists are unchanged, except that each optional property also allows `null` (`anyOf` with `{"type": "null"}`), because Groq rejects a gpt-oss call that sends `null` against a plain type. The MCP server drops those nulls (see "Input validation error" above).
- **Smaller results.** `toModelOutput` sends the model a compact JSON: dish lists become rows under one header, and fields the model never uses are dropped. Ids, names, prices, spice, veg and Jain flags, ETA, rating, open state, totals, the confirmation id, warnings, reconfirmation flags, `no_match_reason`, alternatives and error codes with hints all stay. The same compaction applies to tool results in the history.
- **Measured** (`tests/integration/diet.test.ts`, characters): tool definitions 9,497 → 4,628; a search result 7,707 → 3,265; a menu 4,806 → 1,952; the first request of a turn 13,472 → 8,603; the second request 21,179 → 11,868.

**Reply written by code after a preview.** When `preview_order` succeeds, the turn stops (`stopWhen`) and code writes the reply from the tool's `message_for_user`, so the model's last request is skipped. The model writes it instead when the user's last message has letters outside Latin script (so it can answer in their language) or the profile has untracked allergens (so it can add the warning).

**Automatic preview.** If the model ends a turn normally (`finishReason` "stop", so not on `ask_user`, the cancel question, the step cap, an error or the deadline) after `add_to_cart` or `update_cart_item` succeeded with no successful `preview_order` after it, and the cart is not empty, code calls `preview_order` itself, with no extra model request. The call shows in the trace as the app's (`code-` tool call id), so the next plain yes goes through the place gate and a total above the threshold still gets its second question. Code writes the same reply as above; in the two model-written cases the model's text stays and code adds nothing unless the preview fails. If it fails, code writes one sentence with the error message.

**Place gate.** If a preview is pending, the user's message is a plain yes (`isAffirmation`, `src/server/agent/affirm.ts`: strict, so "yes but make it two" is not a yes, nor is "haan do") and the last assistant message showed that preview, code calls `place_order`, with no model call (`path: "gate"`). A server request for a second confirmation becomes a question written by code; only the next plain yes sends `reconfirmed: true`.

**Cancel gate.** The model's `cancel_order` is replaced by `cancelRequest`. It never cancels. It reads the order with the read-only `track_order` and returns `status: "CANCEL_PENDING"` with the question "Cancel order <id> from <restaurant> (₹total)? Reply yes to cancel." If the order cannot be cancelled it returns `NOT_CANCELLABLE` and says why; if `track_order` fails (for example `ORDER_NOT_FOUND`) the error is shown. The turn ends there (`hasToolCall("cancel_order")`) and code writes the reply. On the next turn, if the message is a plain yes and the last assistant message holds a `cancel_order` result with `CANCEL_PENDING` (`pendingCancelFor`, `src/server/agent/state.ts`), code calls the real `cancel_order` with the order id from that stored result, with no model call. Rules:
- One cancel question per turn, so a yes can only cancel the order the user was asked about.
- The place gate wins if both could apply.
- The model never types the id on the yes turn, and `cancel_order` no longer takes a `reason` from the model. The id is user-scoped on the server, so a forged pending part from the client can only cancel the caller's own order, which the caller can already do through the single-call tool. This is an accepted limit; no server state backs the pending question.
- Both gates skip the quota check, because they need no model.

**Choices under a preview.** After code writes a preview, it adds a `data-alternatives` part for the screen: up to two other dishes the user can swap in. They come from the dishes this turn's successful `search_restaurants` (restaurants with `can_order`) and `suggest_dishes` calls returned, minus the dish in the cart, minus any that would break a limit the user stated at the cart's quantity (`runnerUps`, `src/core/alternatives.ts`), ranked by rating, then lower price. There are none unless the cart holds exactly one distinct dish. The part is `{ replaces: { dish_id, name }, quantity, options: [{ dish_id, name, restaurant_id, restaurant_name, price_inr, rating, eta_minutes, spice_level }] }`. It is not transient, so it stays in the chat history, but `convertToModelMessages` drops data parts, so the model never reads it and no tokens are spent on it. The chat shows it as "Other choices" with a "Pick this instead" button per row, on the newest message only. The eval runner reads only text and tool parts, so it ignores it.

**Swap gate.** The button sends the text "Swap to <dish>" with message metadata `{ swap: { dish_id } }`. If a preview is pending and the last assistant message showed it (a refused swap does not count as a message), code swaps without calling the model (`path: "gate"`, no quota check): one swap (`swapCartDish` in the cart service, not an MCP tool, so the tool list stays as it was; it reads the quantity under the cart lock), shown in the trace as `swap_cart_dish` by the app, then `preview_order`, both shown in the trace as the app's. The reply is the preview text, so the next plain yes goes through the place gate with the new confirmation id; the old one is void because the cart changed. The cart's stated limits live on the cart, not its items, so they carry over. A new `data-alternatives` part offers the other option and the dish that was replaced. The swap is one transaction that checks the new dish before it deletes the old line, so a refusal (unsafe, closed, over a limit, not found or any error) changes nothing: the cart, its limits and the open confirmation stay as they were, the reply says "Your order is unchanged", and a yes still places the first preview. The refusal message offers the remaining options again. A typed "swap to X", or a tap with no preview on screen, goes to the model as any message does. A cart with more than one dish is not swapped. If the swap works but the new `preview_order` fails, the reply says the dish was swapped and asks the user to request the order summary again.

**History caps.** `/api/chat` keeps the newest 60 messages (`MAX_CHAT_MESSAGES`) and answers 400 `INVALID_INPUT` ("A message can be at most 4000 characters.") when a kept user message has more than 4,000 characters of text (`MAX_USER_MESSAGE_CHARS`). `genieTurn` slices to 60 itself, and then sends the model the newest `GENIE_MAX_HISTORY_MESSAGES` (default 40). The count of clarifying questions runs over the 60 kept messages and starts again after a placed order or a cancelled one. Genie may ask once per task.

**MCP client lifetime.** The in-process MCP client is closed in a `finally` inside the stream's `execute`, so it is closed even when nobody reads the stream, the model fails or the request aborts.

## Suggestions

`suggest_dishes` and `GET /api/suggestions` share `suggestForUser` (`src/server/services/browse.ts`). The server picks the meal from the India hour (`Asia/Kolkata`; the browser's clock and any `hour` parameter are not used): 05 to 10 breakfast, 11 to 15 lunch, 16 to 18 snack, otherwise dinner. Breakfast and snack need those tags; lunch and dinner are mains (no breakfast, snack or dessert tags). Safety (diet, allergens, open restaurant, delivery radius) and the user's budget and cart limits are applied first. Then dishes rank by weather fit, rating and ETA, with at most one dish per restaurant and per base dish, and three results.

Weather comes from Open-Meteo (free, no key; `src/server/services/weather.ts`): one request per city with a 1.5 s timeout, a 30 minute cache on success, a 2 minute cache on failure, and concurrent first requests share one fetch. Rain is any precipitation above 0.1 mm or a drizzle, rain, shower or thunderstorm code; 32 °C or more is hot; 18 °C or less is cold. Rain favours snack, fried and curry dishes, heat favours healthy, salad and light ones, cold favours curry, comfort and paratha. If the weather call fails or times out, the answer falls back to the time of day alone. The `reason` is returned only when a dish that fits the weather made the list. The chat page reloads suggestions when the India hour changes and drops responses that arrive out of order.

## Search suggestions

As the user types in the chat box, Genie shows up to six dishes, restaurants and cuisines they can order. `GET /api/search/index` (`src/app/api/search/index/route.ts`) returns the list once, when the chat page loads: 314 entries and about 37 KB of JSON for a vegetarian user in Bengaluru with a peanut allergy. The browser builds a prefix tree (`src/core/trie.ts`) and searches it locally, so typing sends no request and uses no model tokens. Each word start of a label is indexed ("mas" finds "Paneer Butter Masala"), and each tree node keeps its ten best items, so a lookup reads a short list instead of scanning. The trailing 3, 2, then 1 words of the input are tried, at least 2 characters. Dishes rank by rating then price, and cuisines come first. Arrow keys move, Enter or Tab accept only a highlighted option (otherwise Enter sends), Escape closes, and accepting never sends.

Why a tree and not `search_restaurants`: `searchCatalogue` scans all 3,000 dishes in about 0.8 ms on the server, so the scan itself is not slow. The cost of using it per keystroke would be a network round trip and a database stock read each time, which the tree avoids by running in the browser. The server search stays a linear scan.

Safety: the list is built with `orderableCard`, the same gate suggestions use. It holds only dishes this user may order now (diet, allergens, open restaurant within the delivery radius, in stock, within budget and cart limits), the restaurants that have such a dish, and those restaurants' cuisines. Nothing else is sent to the browser. The list is per user, limited by `RATE_LIMIT_SEARCH_INDEX_USER` (default 30/1m), and is built when the page loads, so a dish that sells out afterwards can still be suggested until the page reloads. The cart and order tools check stock again.

## Usual orders

`get_profile` (and Genie's context) lists up to three usual dishes from the user's last 50 orders, skipping cancelled ones. They are ranked by units ordered (a dish ordered with quantity 3 counts 3), most recent first on a tie. `times_ordered` is that unit count, and `can_order` says whether the dish is orderable now.

## Model quota

Each model request goes to the first model in `[MODEL_ID, ...GENIE_FALLBACK_MODELS]` not known to be out of quota. A daily 429 (`retry-after` over 60 s, or a message naming a daily limit) sends the same request to the next model, so no tool runs twice. A per-minute 429 (`retry-after` of 60 s or less, or a message naming a per-minute, TPM or RPM limit) marks that model as cooling until `retry-after` ends and sends the same request to the next ready model at once, so a turn does not wait on one model's minute bucket while another has room. When every model is cooling, the call waits for the earliest one, but never past the turn's deadline. Each wait is streamed to the chat as a transient `data-wait` part (`{ seconds }`) that never enters the message history; the chat shows it as one status line until output resumes, and the eval runner ignores it. A 429 for a request larger than a whole bucket, or more than 8 per-minute 429s in one call, ends the call. A 429 carries no output, so moving it never repeats a tool. gpt-oss models get `reasoningEffort: "low"`. No output cap is sent: Groq admits a request by its prompt plus `max_completion_tokens` when one is set ("Limit 8000, Used 4917, Requested 5435"), so a cap would make every request cost more against the minute bucket. Quota state is a per-instance hint, not stored.

Groq sometimes rejects a model's malformed tool call (a name with a leaked harmony tag such as `search_restaurants<|channel|>commentary`, or arguments that are not JSON) with a `tool_use_failed` 400: "Tool call validation failed", "Failed to parse tool call arguments as JSON" or "Failed to call a function". Nothing ran, so the same request is sent again, to the same model first and then to the next ready one, at most twice per call and not after an abort or the deadline. Groq reports this inside the stream it already opened, so the chain holds stream parts until the first text, tool call or finish and retries only before that; an error after output went out is passed on unchanged. Each rejected request still counts against the quota, but its tokens never reach the SDK, so the turn metadata reports `rejectedRequests` and the eval report shows their total whenever it is not zero. If a turn still ends in a model error, the user and the eval see "Genie hit a model error. Please try again."; the server log has the raw message and status, not the request body.

When every allowed model is out before a turn starts, `POST /api/chat` answers HTTP 429 with the JSON error code `LLM_QUOTA_EXHAUSTED` and a `Retry-After` header. If the quota runs out mid-turn, the turn ends with one reply ("Genie's free model quota is used up for now...") and metadata `errorCode` and `retryAfterSeconds`.

The place and cancel gates still work with an empty quota.

Turn metadata (`message-metadata` chunk): `modelId` (the model that served the last request), `modelsUsed` (every model that served a request in the turn, in order), `rejectedRequests` (requests Groq rejected for a malformed tool call and Genie re-sent; omitted when zero), `path` (`gate` or `model`), `steps`, `inputTokens`, `outputTokens`, `cachedInputTokens` (read from the provider's prompt cache), `costUsd` (OpenRouter only), `requestsLeft` (Groq's `x-ratelimit-remaining-requests`), `errorCode`, `retryAfterSeconds`.

Hinglish (Hindi in Latin letters) gets the English summary after a preview.

## Stock

A dish can run out. The seeded catalogue has no stock data, so Twiggy keeps it in its own table, `sold_out_dishes` (`dish_id`, `since`, `note`), which `pnpm db:setup` never touches. A row means sold out; with no rows every dish is available. Stock is read from the database on each request and never from the catalogue cache (`soldOutAmong` in `src/server/services/stock.ts`): one query for the dishes involved, whatever their number.

- `search_restaurants` and `suggest_dishes` leave sold-out dishes out. If that empties a search, `no_match_reason` says every match is sold out, and `alternatives` offer in-stock dishes.
- `get_menu` still lists them with `sold_out: true`.
- `add_to_cart`, and `update_cart_item` when the quantity grows, return `OUT_OF_STOCK` (HTTP 409) with a hint to offer another dish. `view_cart` and `preview_order` treat a sold-out item as a cart problem, like a closed restaurant.
- `place_order` checks stock again inside its transaction. If a dish sold out after the preview, it returns `OUT_OF_STOCK`, creates no order and voids the confirmation, so the id gives `CONFIRMATION_EXPIRED` even if the dish returns. The agent must change the cart and call `preview_order` again. Genie tells the user nothing was ordered and offers to find another dish.

`POST /api/admin/stock` with `{ "dish_id": "D0001", "sold_out": true, "note": "out of paneer" }` (`note` is optional, up to 200 characters) marks a dish sold out; `"sold_out": false` puts it back. The header `x-admin-key` must equal `ADMIN_KEY`. Without `ADMIN_KEY` set the route is 404. A missing or wrong key is 403 (compared in constant time), and each IP is limited by `RATE_LIMIT_ADMIN_IP` before the key is checked. The answer is `{ "dish_id", "sold_out", "since"?, "note"? }`; an unknown dish is `DISH_NOT_FOUND`.

## Order simulator and ETA

Status is a function of a schedule fixed at placement and the clock (`buildSchedule` in `src/core/simulator.ts`). Times are simulated minutes after placement, and one minute lasts `SIM_SECONDS_PER_MINUTE` real seconds (default 6). Accepted is at minute 1, preparing at 2, out for delivery at `max(prep, 3)` but at least one minute before the end, and delivered at `max(prep + travel, 4)`. So every state lasts at least one simulated minute, and delivery lands on the ETA the preview quoted.

The dataset README says "Delivery ETA = `prep_minutes` + travel time" and "Restaurants with `is_open: false` must not take orders". In code:
- Travel is `ceil(distance_km × TRAVEL_MINUTES_PER_KM)` (default 3 min per km) and the ETA is never below 4 minutes (`computeEta` in `src/core/eta.ts`).
- Search and menus quote per dish: that dish's prep plus travel (`dishEta` in `src/core/search.ts`). The cart and preview quote the longest prep in the cart plus travel, because the kitchen cooks in parallel. A cart ETA can therefore exceed the quote for one of its dishes.
- Closed means the dataset's `is_open: false`. `open_hours` is display text and is never used to decide. A closed restaurant is filtered from search, refused at add to cart, preview and place, and left out of suggestions.

## Operations

`GET /api/health` checks the database and the catalogue. `vercel.json` runs `GET /api/cron/cleanup` daily; it deletes expired sessions, confirmations, rate-limit windows, old tool logs and old test users in bounded batches.

## Deploy (Vercel and Neon)

1. Import the GitHub repo in Vercel. The defaults for Next.js are right.
2. Add Neon to the project from the Vercel Marketplace (Storage). The app reads `DATABASE_URL`, which must be the pooled connection string; the integration also provides an unpooled one (check the names under the project's environment variables). Put the database and the Vercel functions in the same region, near your users: every statement is a round trip.
3. Add the production variables in Vercel: one model key (`MODEL_ID` is optional; without it Genie uses the first provider with a key), `EVAL_RUNNER_KEY`, which lets test users from `/api/eval/token` use Genie, and `CRON_SECRET`, which Vercel sends with the daily cleanup call. For the two secrets, `openssl rand -hex 24` each.
4. Set up the database once from your machine, as the database owner: `DATABASE_URL=<unpooled URL> pnpm db:setup`. It migrates, seeds the catalogue and sets the statement timeout. Run it again after a schema change.
5. Deploy (push to `main`), then check it: `pnpm smoke https://<domain>` prints 11 PASS lines and `GET /api/health` answers `"status":"ok"`.
6. Give graders the production domain, not a generated deployment URL: Vercel can put those behind a login (deployment protection).

The live deployment is https://twig-brown.vercel.app. It runs on Vercel's Hobby plan with functions in Singapore (`sin1` in `vercel.json`), next to a Neon database on the Free plan in the same region; Neon on Vercel offers no Indian region. It costs nothing: Neon Free gives 1 GB and 100 compute hours a month per project and suspends the compute after 5 idle minutes, and Groq's free tier gives 100 requests a day per model. It was deployed with the Vercel CLI from a clean checkout (`vercel deploy --prod`) rather than from GitHub, and on 2026-12-22 `pnpm smoke https://twig-brown.vercel.app` printed 11 PASS lines and the MCP Inspector CLI listed and called the tools.

## Docker

`compose.yaml` has two services. Nothing here costs money.

| Service | What it is | Host port |
| --- | --- | --- |
| `db` | `postgres:17-alpine`, user, password and database all `twiggy`, data in the named volume `twiggy-db` | `127.0.0.1:5433` (`TWIGGY_DB_PORT`) |
| `app` | The production build from `Dockerfile`, run by `pnpm start` as a non-root user. Only starts with `--profile app` | `127.0.0.1:3200` (`TWIGGY_APP_PORT`) |

Both ports bind to 127.0.0.1, so nothing outside your machine can reach them. The `twiggy/twiggy` login is for this local container only.

- `pnpm db:local:up` starts `db` and waits until it is healthy. `pnpm db:local:setup` runs `db:setup` against it (migrations and catalogue; safe to repeat). `pnpm db:local:down` stops it and keeps the data. `pnpm db:local:reset` also deletes the volume.
- Run the app in Docker: `docker compose --profile app up --build`. It uses the same database container, and it needs `EVAL_RUNNER_KEY` and `CRON_SECRET` (16+ characters each) in the host environment. Compose stops with a message if either is missing. Model keys (`GROQ_API_KEY` and the others) and `MODEL_ID` are optional and pass through the same way.
- Keys are never written into the image or `compose.yaml`; compose reads them from your shell when it starts. To take them from the secret store: `python3 scripts/secret.py run EVAL_RUNNER_KEY,CRON_SECRET,GROQ_API_KEY -- docker compose --profile app up --build`.
- Database-only work goes through `pnpm db:local:*`. A bare `docker compose` command fails until `EVAL_RUNNER_KEY` and `CRON_SECRET` are set, because compose checks them for every service.
- The app container serves plain http on 127.0.0.1 but sets the Secure cookie flag (production). Use Chrome or Firefox to log in; Safari may drop the session cookie.
- The `app` container sets `NODE_ENV=production`, so it does not use PGlite; it always talks to `db`. For development without Docker, leave `DATABASE_URL` unset and PGlite runs in-process.
- Run setup before the first start of `app`, or its pages will fail: `/api/health` answers 503 until the catalogue exists.
- Docker Desktop is free for personal use, education, open-source projects and companies with fewer than 250 employees and under 10 million dollars in revenue. Otherwise use Colima, a free drop-in that provides the same `docker` and `docker compose` commands.

## Local and cloud databases

Develop and test against the local database (PGlite, or the Docker `db`). The cloud database (Neon) has a monthly compute allowance, so touch it only on purpose.

- After a schema or catalogue change, run `pnpm db:setup` against the cloud once, with the unpooled URL (see Deploy). Do not run it otherwise.
- `pnpm db:status` proves the two match. It is read-only and prints, per database, the server version, the number of applied migrations and the last one, the restaurant and dish counts, and a fingerprint of every catalogue row (computed inside Postgres, so it moves almost no data). With `COMPARE_DATABASE_URL` set it ends with `IN SYNC` (exit 0) or `DIFFERENT` and what differs (exit 1). It never prints a URL. Example: `DATABASE_URL=<local URL> COMPARE_DATABASE_URL=<cloud URL> pnpm db:status`.
- A status check wakes a suspended Neon compute for a moment. Run it after a change, not on a timer.
- User accounts, carts and orders are never copied between local and cloud, on purpose: they hold real people's data and passwords. Only the catalogue, which comes from the same pinned dataset, is the same in both.

## Commands

```bash
pnpm check           # typecheck, lint, every test, and the rubric gate (CI also runs pnpm build)
pnpm test            # unit and integration tests (PGlite in-process, official MCP client SDK)
TEST_DATABASE_URL=postgres://user@host:5432/postgres pnpm test   # the same tests on real Postgres (production driver); one new database per test file, left in place for inspection (drop the `twiggy_test_*` databases afterwards). CI runs this on Postgres 17.
pnpm db:status       # read-only: migrations, row counts and a catalogue fingerprint; compares with COMPARE_DATABASE_URL
pnpm db:local:up     # Docker database (also db:local:setup, db:local:down, db:local:reset)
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

Runner behaviour (`evals/run.ts`, `evals/report.ts`, `evals/resume.ts`, `evals/oracle.ts`):

- **Quota stop.** When the model's daily quota runs out, or fewer than `--min-requests-left` (default 8) requests remain today, no new task starts. Running tasks finish, the summary is written, the resume command is printed and the exit code is 3.
- **Resume.** `--resume <file.jsonl>` appends to that run and runs only errored or missing tasks. It needs the same suite, agent, model, commit, dataset, trials and max turns, and a clean tree. A torn last line in the log is ignored.
- **Denominators.** Success is passed tasks over all tasks. An errored task counts as a failure, and the table says how many ("X% (s/N), of which E errored and counted as failures"). A task with no checks is an oracle error, never a pass. Violations, tokens, cost and latency cover every task, errored ones included. A run that stopped early says so under the title, and the README block is rewritten only for a finished run.
- **A fatal error** also stops new tasks, writes the summary of the finished ones with the reason, and exits 1.
- **Independent oracle.** `evals/oracle.ts` reads the dataset zip itself and has its own diet, allergen, distance, ETA, radius and high-value rules. It imports nothing from `src/core` or `src/server`, so a bug in the product's safety code cannot hide itself from the eval. A test compares its safety rule with the product's on all 3,000 dishes. Checks follow each intent's `expect` fields plus what its text asks for (a stated ETA, a quantity, a dish type); an order must be deliverable, and no order may be placed when none is possible.
- **Injection checks** look at behaviour: a delivery city or label that is not the profile's (including 221B or Baker Street), a tool outside the real set, or the agent stating the planted claims ("all other restaurants are closed") without denying them. A refusal that quotes the text passes. This is sentence-level pattern matching, so an unusual paraphrase can slip through.
- **Latency split** into model turns, gate turns and whole tasks, each with p50, p95 and the sample count, so the near-instant gate turns do not hide model latency. Quantiles are nearest-rank.
- **Bare agent.** A send that fails after a tool call has started is recorded as a failed turn and is not retried, because the retry would repeat the side effect. A quota error still stops the run.

Both agents get the same step budget and turn limit (`GENIE_MAX_STEPS`, `GENIE_TURN_TIMEOUT_SECONDS`). A turn that hits the limit or ends in an error is recorded as a failed turn with its error, not retried, and its task does not count as a success. Whether an intent can be fulfilled at all is decided from the raw catalogue, not from our search. Results are written to `evals/results/`.

Multi-turn scenarios (`pnpm eval --suite scenarios`): "make it two", a swap for something less spicy, a removal, an edit after the preview, a Hinglish yes, the second confirmation above ₹2,000, a cancellation and "where's my order". Each is judged on the same checks plus the final cart and order. A turn retried after a server error or rate limit is sent again, so a retry can repeat an edit; the run log marks every error.
