# Twiggy Genie architecture

One Next.js app holds the three pieces: the Commerce REST API, the MCP server and Genie. They share one set of services, so a rule written once holds for every client.

```mermaid
flowchart LR
  ext["Claude, Cursor, MCP Inspector, grader agent"] -- "Bearer twg_…" --> mcp["/mcp (stateless Streamable HTTP)"]
  web["Web pages"] -- "session cookie" --> rest["REST /api/*"]
  web -- "session cookie" --> chat["/api/chat (Genie)"]
  chat -- "in-process fetch, same handler" --> mcp
  mcp --> svc["services: browse, cart, checkout, orders, tokens, users"]
  rest --> svc
  svc --> core["core (pure): guardrails, search, menu, eta, pricing, simulator, sanitize"]
  svc --> db[("Postgres: Neon in production, PGlite locally; tests run on both")]
```

## Layers

| Layer | Path | Rule |
|---|---|---|
| Core | `src/core` | Pure functions over plain data. No I/O, no framework imports. Business rules arrive as a `Rules` argument. |
| Services | `src/server/services` | Every read and write, with the user id from authentication. REST and MCP both call these. |
| MCP | `src/server/mcp` | Tool definitions (zod input and output schemas) over the services. The user id reaches handlers only through `authInfo`, never through tool arguments. |
| Agent | `src/server/agent` | Genie: prompt policy, the code gate for confirmations, model selection. |
| Routes | `src/app` | Thin adapters: authenticate, parse, call a service, serialise. |
| Config | `src/server/config.ts` | Every tunable, read once and validated at boot (`src/instrumentation.ts`). `.env.example` lists them all with their defaults; a test keeps the two in sync. |

## Request flows

**A third-party agent orders over MCP.** `/mcp` checks the bearer token (SHA-256 hash lookup, cached per instance), applies the per-token rate limit, then serves the request with a fresh stateless MCP server bound to that user. A declared `Content-Length` over 1 MiB gets 413 before the token check; a chunked body is counted after it, so with no token it gets 401. The order is deliberate: the server never reads a body for a caller without a token. A POST whose `Accept` does not name `text/event-stream` gets one plain JSON body instead of 406; a client that accepts SSE keeps SSE. `initialize` reports `tools.listChanged: false`, because a stateless server never sends `tools/list_changed`. `GET` and `DELETE` answer 405 (`Allow: POST`). A missing or bad token gets 401 with `WWW-Authenticate: Bearer realm="twiggy"` and a JSON body. The server publishes no OAuth discovery metadata, so clients such as Cursor keep sending the configured header. Typical order: `search_restaurants` → `get_menu` → `add_to_cart` → `preview_order` → the user says yes → `place_order(confirmation_id)` → `track_order`.

**Genie.** `/api/chat` authenticates the session and loads the user's state. If a preview is on screen and the message is a plain yes, code places the order without calling the model. If the cart has changed since that preview, code answers the yes with a short note to ask for a new summary, also without the model. If the last assistant message asked to cancel an order and the message is a plain yes, code cancels that order, also without the model. Otherwise the model runs with this turn's subset of the MCP tools (never `place_order`, `get_profile` or `view_cart`; `track_order` and `cancel_order` only around an order), shortened for the model, plus `ask_user`; its `cancel_order` only asks the question (details in [REFERENCE.md](REFERENCE.md#genie-turns)). The request keeps the newest 60 messages, and the model sees the newest `GENIE_MAX_HISTORY_MESSAGES` of them. A successful preview ends the loop and code writes the reply. If the model changed the cart and ended without previewing, code calls `preview_order` itself, so a yes always has a confirmation to answer. The model is chosen from `[MODEL_ID, ...GENIE_FALLBACK_MODELS]`, skipping any whose daily quota is gone or whose per-minute bucket is empty. Genie's MCP client calls the same handler in-process: same tools, same service-level guardrails, no network hop and no extra token. It skips the bearer check and the per-token limit; the per-user and global chat limits apply instead. A turn runs at most `GENIE_MAX_STEPS` model steps (default 10) and has one deadline, `GENIE_TURN_TIMEOUT_SECONDS` after it starts (default 90, allowed 10 to 110, under the chat route's 120 s limit). The model loop, its tool calls and the code gate all stop at that deadline, and the user sees "Genie took too long to answer. Check your cart and orders before trying again." A tool call already running on the server can still finish, which is why the message points to the orders; the single-use confirmation id means a retried yes cannot order twice. The database reads before the model starts are bounded by the database's statement timeout (below).

**Live tracking.** `GET /api/orders/:id/events` streams status over Server-Sent Events. Status comes from a schedule fixed when the order is placed, so the stream computes it from the clock: it sleeps until the next simulated minute, waking at least every `TRACKING_RECHECK_SECONDS` (default 5). It re-reads the order row on every wake-up, and once more right before it sends DELIVERED, so a cancellation made elsewhere appears within that interval and the stream never disagrees with `track_order`. It closes before the function time limit; the browser reconnects on its own.

**Sign-up.** The page sends name (optional), email and password to `POST /api/auth/signup`. The route runs these steps in order: the bot check (Vercel BotID Basic, only on Vercel, only on sign-up and login), the per-IP limit, input validation, the per-email limit, the email check, then one transaction that creates the user, profile, cart and session. The email check refuses a throwaway domain from a vendored list, then asks DNS whether the domain can receive mail. A DNS timeout or error lets the address through. `/mcp` and `/api/eval/token` never go through the bot check. The new account lands on `/profile?welcome=1`.

**Food set.** `profiles.food_set_at` is null until the user first saves diet or allergies. Until then the profile reads as no restriction (diet `nonveg`, no allergies) and the app says food is not set instead of showing a guess. Existing accounts and test users count as set, so Genie's rules and the grader contract are unchanged.

**Delivery address and pods.** The user sets it on the profile page with one of four sources: the city centre (the default), the browser's GPS (asked only when the user taps the button), pasted coordinates, or a place found by typed search. Search goes through our server to Photon and sends only the typed text and the city's box. A point must lie within `DELIVERY_RADIUS_KM` of a restaurant, or the save fails with 422. The profile stores the point rounded to 5 decimals and its H3 cell at res 8 (about a neighbourhood). Search takes its candidates from the same pod index (`cityReach` in `src/core/search.ts`, `reachInCity` in `src/server/services/location.ts`): pods give the candidates, then exact distance within `DELIVERY_RADIUS_KM`, then the same-city rule. Restaurants are grouped by pod, the res-7 parent of a cell (`src/core/pods.ts`). "Which restaurants deliver here" reads the pods in a disk around the point and ranks by exact distance, so the answer equals a full scan. Only a web session can change the address: an API token gets 403 there, and no MCP tool accepts an address. The address is part of the preview fingerprint, so changing it voids open previews, and each order stores a snapshot of the address it was placed with.

## Confirmation state machine

`preview_order` creates a confirmation bound to the user, the cart version, a hash of the items, and a fingerprint of the delivery address, budget and safety profile. `place_order` then runs these checks in order. Why the id lives in code: a model can be talked into anything, including "the user said yes". So the yes is not something the model can claim. Only `preview_order` makes an id, it is random (120 bits), tied to this user and this exact cart, works once and runs out after the configured time (10 minutes by default). `place_order` is code that refuses any id that is missing, blank, unknown, someone else's, expired, used or stale. The tests that prove it are `tests/integration/mcp-confirmation.test.ts` and `tests/integration/m2-orders.test.ts`. Expiry uses the app clock, so a few seconds of skew between instances is accepted against a 10-minute TTL. A blank id gets `CONFIRMATION_REQUIRED`; an id longer than the id format is `CONFIRMATION_NOT_FOUND` with no database lookup. The expiry message names the configured time. `place_order` reads `restaurants.is_open` inside its transaction, so a restaurant closed in the database after the preview is refused with `RESTAURANT_CLOSED` even on a warm instance with a cached catalogue; the confirmation stays unused. Add, preview and search still use the catalogue.

```mermaid
stateDiagram-v2
  [*] --> Lookup: place_order(confirmation_id)
  Lookup --> Refused: not this user's id (CONFIRMATION_NOT_FOUND)
  Lookup --> Refused: already used (CONFIRMATION_USED, returns the order id)
  Lookup --> Refused: voided by a newer preview or a sold-out dish (CONFIRMATION_EXPIRED)
  Lookup --> Refused: past its TTL (CONFIRMATION_EXPIRED)
  Lookup --> Refused: cart, address, budget or diet changed (CART_CHANGED)
  Lookup --> Refused: closed restaurant or unsafe item
  Lookup --> Armed: total above the high-value threshold or over budget, first call
  Armed --> Placed: called again with reconfirmed=true
  Lookup --> Placed: no second confirmation needed
  Placed --> [*]: one transaction marks the confirmation used, inserts the order, clears the cart
```

`preview_order` voids every earlier unused confirmation of the user in its own transaction, so only the latest summary can place an order. `place_order` locks the cart row and then the confirmation row, in the same order as `preview_order`, so concurrent calls neither deadlock nor create two orders.

Code enforces the id because a prompt rule can be talked away and we cannot instruct a third-party agent. The id proves a preview of this exact cart happened recently for this user. It cannot prove that a person read it; Genie closes that gap by never giving the model `place_order`.

## Asking versus acting

Genie acts when the request names food (a dish, a cuisine, "something spicy", "my usual") and a safe match exists. It searches, adds the best match (fits every limit the user stated, then highest rated, then cheapest) and previews. It asks only when the answer changes the outcome and the profile cannot give it: no food named and no usual, an unclear reference ("make it two" with an empty cart), a restaurant name it cannot find, or nothing safe that matches. Diet, allergens, address and budget come from the profile, so it never asks about them.

Code holds the limit of one question per task. A question goes through the `ask_user` tool, which ends the turn. `clarificationsUsed` (`src/server/agent/state.ts`) counts the questions since the last placed or cancelled order, and once one has been asked, `ask_user` is no longer offered to the model, so a second unclear turn ends in a pick and a preview instead. The preview, and the code gate that waits for a plain yes, give the user the last word either way. Under a one-dish preview Genie also offers two runner-up dishes; tapping one swaps it in through a code gate that makes no model call, so the user compares without spending tokens and still has to say yes to the new preview.

## Order lifecycle

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED: minute 1
  ACCEPTED --> PREPARING: minute 2
  PREPARING --> OUT_FOR_DELIVERY: minute max(prep, 3), at least 1 before the end
  OUT_FOR_DELIVERY --> DELIVERED: minute max(prep + travel, 4)
  PLACED --> CANCELLED: full refund
  ACCEPTED --> CANCELLED: full refund
  PREPARING --> CANCELLED: 50% refund
```

Times are simulated minutes after placement. Every state lasts at least one minute, and the order arrives exactly at the ETA quoted at preview: longest prep time in the cart plus travel, never below 4 minutes. Search quotes per dish (that dish's prep plus travel), so a cart's ETA can be higher than one dish's quote. Status is a pure function of the schedule and the clock (`src/core/simulator.ts`). No worker or cron job advances orders, so the simulator survives cold starts and is tested with a fake clock. `SIM_SECONDS_PER_MINUTE` sets the speed.

ETA everywhere is the longest prep time in the cart plus `ceil(distance_km × TRAVEL_MINUTES_PER_KM)`, from one function in `src/core/eta.ts`.

## Guardrails, outermost first

1. **Data loading.** Restaurant descriptions pass through `sanitize.ts`: Unicode normalisation (NFKC), invisible characters removed, then any sentence that matches one of its patterns for instructions aimed at AI assistants is dropped. Names that match are replaced whole, and the listing gets a `content_warning` flag. This is pattern matching. It over-blocks on purpose (any sentence about a delivery address goes) and a rewording that avoids every pattern would get through. That is why it is only the first of six layers. Tool output goes further: the MCP schemas leave restaurant descriptions out entirely, and names outside a plain charset (or over 60 characters) are replaced at load. Both apply at load and again in the tool output schemas; none of the server checks below rely on it.
2. **No address parameter.** No tool accepts a delivery address; orders go to the profile address.
3. **Profile rules in services.** Diet and allergens filter search and menus and are re-checked at add, preview and place time. Per-order limits from `set_cart_constraints` can only tighten.
4. **Confirmation state machine** (above), including the second confirmation above the high-value threshold or over budget.
5. **Genie's code gates.** The model cannot call `place_order`, and its `cancel_order` only asks; code places or cancels after the user's plain yes.
6. **Prompt rules** last. They shape the conversation. The checks above keep it safe.

## Data model

| Table | Holds | Notes |
|---|---|---|
| `users`, `profiles` | Account; diet, allergens, budget, city, address, H3 cell, `food_set_at` | Test users from `/api/eval/token` are flagged `is_eval` and removed after `RETENTION_EVAL_USERS_DAYS`. |
| `sessions`, `api_tokens` | Web sessions and MCP tokens | Only SHA-256 hashes are stored. |
| `restaurants`, `dishes` | The dataset | Raw and cleaned descriptions both kept. Ids kept verbatim (`R001`, `D0001`). |
| `sold_out_dishes` | Dishes that ran out | Operational state kept apart from the seeded catalogue; read per request, never cached, one query with the dish ids as one array parameter. Set through `POST /api/admin/stock`. |
| `carts`, `cart_items` | One cart per user | `version` increases on every change; confirmations bind to it. |
| `confirmations` | Previews | Single use, with TTL, cart version, items hash and context hash. |
| `orders` | Placed orders | Item snapshot, address snapshot, total, schedule, cancellation and refund. |
| `tool_calls` | MCP tool log | Written after the response, sampled by `TOOL_LOG_SAMPLE_RATE`. |
| `rate_limits` | Window counters | One upsert per check; a sliding-window check also reads the previous window's row. Cleanup keeps two windows. |

Money is integer rupees. Delivery is free and menu prices include tax, so the order total is the item subtotal.

## Scaling to 100,000 users

Assumed peak (estimate, not measured): 5% of 100,000 users active in the busiest hour, one order each, about 12 tool calls per order. That is about 5,000 orders and 60,000 tool calls in an hour: under 2 orders and about 17 tool calls per second on average, with bursts several times higher.

| Concern | Design | Cost at peak (estimate) |
|---|---|---|
| Compute | Stateless functions; MCP runs stateless, so any instance serves any request. | Scales out on Vercel with no session affinity. |
| Catalogue | 120 restaurants and 3,000 dishes held in memory per instance, indexed by city. A search takes its restaurants from the pod index, then scans their dishes and sorts the matches. | No database read for search or menus. |
| Auth | Token hash lookup on a unique index, cached per instance for `TOKEN_CACHE_TTL_SECONDS`. Malformed tokens are rejected before the database. A cache miss also schedules a `last_used_at` update after the response. | At most one indexed read and one deferred write per token per minute per instance. |
| Rate limits | One statement per check: upsert the current window's count and read the previous one (sliding window), per token, per user or per IP. The global chat budget is one row. | About 17 writes per second spread across keys. |
| Writes | Cart changes, one confirmation per preview, one order per place, each a short transaction on per-user rows. The one row every user shares is the global chat counter. | Low single-digit transactions per second for orders; the shared counter takes at most 0.4 writes per second at its default 1,500/hour cap. |
| Logging | Tool-call rows written after the response; sampling configurable. | Up to 17 inserts per second at sample rate 1. |
| Growth | Daily job (`/api/cron/cleanup`) deletes expired rows in bounded batches with indexes on every filter it uses. | Tables stay proportional to active data. |
| Connections | `pg` pool per instance (`DATABASE_POOL_MAX`) on Neon's pooled endpoint. | Many instances share PgBouncer's pool. |
| Live tracking | One stream per watched order, waking at each simulated minute or every `TRACKING_RECHECK_SECONDS`; one indexed read per wake-up and one before DELIVERED. | At most `TRACKING_STREAM_SECONDS / TRACKING_RECHECK_SECONDS + 1` reads per stream (11 by default). |

**Measured request latency** (2026-12-21, `pnpm bench http://localhost:3100 100`): production build of commit 61f4f75 (`next start`), PGlite in the same process, Apple M4. One MCP client made 700 sequential calls over loopback HTTP after two unrecorded warm-up rounds; 100 samples per tool.

| Tool | p50 ms | p95 ms | max ms |
|---|---|---|---|
| `search_restaurants` | 3.2 | 4.7 | 11.0 |
| `get_menu` | 2.8 | 3.6 | 4.5 |
| `add_to_cart` | 3.6 | 5.1 | 7.4 |
| `view_cart` | 3.0 | 4.6 | 5.0 |
| `preview_order` | 3.2 | 4.0 | 5.4 |
| `place_order` | 3.7 | 5.5 | 6.4 |
| `track_order` | 2.8 | 4.2 | 4.5 |

These figures come from a local client: auth, the rate-limit write, the tool's work, MCP framing on both sides and loopback HTTP. They have no network hop to the database. On Vercel with Neon in the same region, each statement counted below adds a round trip.

**Measured at 100,000-user volume** (2026-12-21; raw outputs in [perf/2026-12-21-scale.md](perf/2026-12-21-scale.md)): Postgres 15.20 through the production driver, after `pnpm db:setup` and [`scripts/scale-volume.sql`](../scripts/scale-volume.sql): 100,000 users with profiles, carts and tokens, 510,000 orders (10,005 for one heavy user), 600,000 confirmations and 2,000,000 tool-call rows (916 MB). Load generator, one `next start` process and Postgres shared one Apple M4 (10 cores) over loopback, so these are per-instance figures, not a cluster test; Neon adds a network round trip per statement.

- **Latency, one client** (`pnpm latency`, 100 samples): every MCP tool and REST endpoint except signup and login answers in 1.4 to 5.2 ms at p50 and at most 6.5 ms at p95, the live-tracking stream's first event included. Signup and login take 12 to 13 ms at p50 (p95 14.3); about 7 ms of that is argon2id, timed separately. The order flow under `pnpm bench`: p50 2.7 to 3.8 ms, p95 3.7 to 5.7 ms. `auto_explain` caught a 20 ms positive control and no application statement over 5 ms in about 2,100 calls.
- **Pages:** the server returns each page's HTML in 1.8 to 2.0 ms (p50). In Chrome, against the same build on the local PGlite database, first paint takes 44 to 76 ms and largest paint 48 to 108 ms per page, with 12 to 26 KB transferred (one load each, warm cache).
- **Cold start:** `next start` is ready in 62 ms. The first request opens the pool and loads the catalogue (120 restaurants, 3,000 dishes) into memory in 50 ms; warm requests take about 2 ms. `pnpm db:setup` loads the dataset into an empty database in about 0.5 s.
- **Statements per call** (warm instance, token cached; each counts one rate-limit upsert and the tool-call insert): search 3, menu 3, add to cart 11, view cart 4, preview 8, place 12, track 3, profile 4; 44 for one order. A cold instance adds a token lookup and a deferred `last_used_at` update. The cart lock is a `SELECT ... FOR UPDATE`, which writes no row version: `carts` takes 2 row versions per order (5 with the upsert lock it replaced).
- **Throughput:** 992 and 1,073 tool calls/s with 50 concurrent clients, 296 with one. On earlier code, 922 with 10 clients, and a pool of 20 gave 985/s against 998/s with 5. During a 50-client run on 3a0d669 the server process used 137% CPU, more than one core and more than any other process (all Postgres backends 36%, the load generator 28%), so the server process is the likely limit. We did not isolate what inside it saturates. That is about 60 times the estimated peak-hour average of 17 tool calls/s, and roughly 12 times a burst at 5 times that average; more load means more instances.
- **Heavy user:** the newest 1, 20 or 50 orders of a user with 10,005 orders take 0.01 to 0.03 ms (backward scan of `orders_user_placed_idx`).
- **Retention job** (3a0d669): deleted 529,378 confirmations, 287,670 rate-limit rows, 103,343 sessions and 9,216 old test users with their rows in 3.8 s. The slowest statement, 1.3 s, was one batch of 5,000 test users: the delete itself took 8 ms and the foreign-key cascades to their rows the rest (by schema, all through indexes that start with `user_id`).

**Known limits and the next step for each:**

- The Postgres rate limiter costs one statement per request and keeps one row per key per window. It kept up at about 1,000 requests/s on loopback; over a network every check adds a round trip, so past a few thousand requests per second move it to Redis or the edge. Its windows are sliding, so there is no doubling at a window boundary; the weighted count is an estimate that assumes the previous window's hits were evenly spread.
- Token revocation reaches other instances after up to `TOKEN_CACHE_TTL_SECONDS` (default 60).
- A statement on Postgres stops after `DATABASE_STATEMENT_TIMEOUT_MS` (default 15 s, lock waits included), so a stuck query cannot hold a request until the platform's function limit; the slowest statement measured at 100,000 users is 1.3 s (retention job, above). `pnpm db:setup` sets it on the database, not per connection, so it costs no round trip, but it reaches only connections opened after that run (a pooler's existing connections pick it up as they are replaced), and only the database owner may set it: otherwise setup warns and statements have no limit. Connection attempts have their own limit, `DATABASE_CONNECT_TIMEOUT_MS`.
- The catalogue is static per instance. Live menu or opening-hour changes would need a short cache TTL or a change notification.
- Flooding `/mcp` with well-formed random tokens costs one indexed read each. Rate limiting by IP at the edge (Vercel Firewall) is the right place to stop that.
- Neon's free tier suspends after 5 idle minutes, so the first request after a pause is slower.

## System design concepts in Twiggy

Each concept below is in the code. The last column gives the files.

| Concept | What Twiggy does | Where |
|---|---|---|
| Caching | Four caches, all per instance and all hints, never the source of truth: the catalogue (loaded once, read-only); bearer-token lookups for `TOKEN_CACHE_TTL_SECONDS` (default 60, which is also how long a revoked token can still work on another instance); weather per city, 30 min on success and 2 min on failure; and the model provider's prompt-prefix cache, which the layout allows because the instructions and tool definitions come first and are identical every turn, with per-turn facts only in the newest user message. On Groq's free tier hits vary: none for two identical probes, but 44% of input tokens in the 19-task eval run on 2026-12-22. The token diet saves on every request; `cachedInputTokens` in the turn metadata shows the hits. | `src/server/services/catalogue.ts`, `src/server/services/tokens.ts`, `src/server/services/weather.ts`, `src/server/agent/policy.ts`, `src/server/agent/genie.ts` |
| Rate limiting (sliding window) | One counter per key (IP, user, token, email) per window, kept in Postgres. Allowed when `previous × (1 − elapsed/window) + current ≤ limit`, in one statement. A refusal returns the time until it would pass as `Retry-After`. The client IP is taken from a proxy header only where that proxy is trusted. | `hitRateLimit` in `src/server/services/telemetry.ts`, `clientIp` in `src/server/http.ts`, defaults in `src/server/config.ts` |
| Idempotency | A confirmation id is single use: the final update only succeeds while `used_at IS NULL`, so a retried or double-sent `place_order` never makes a second order. A retry after the first commit returns `CONFIRMATION_USED` with the original order id; a parallel loser can get `CART_CHANGED` instead. The eval runner skips tasks already recorded when resumed, and never retries a send after a tool call has started. | `placeOrder` in `src/server/services/checkout.ts`, `evals/resume.ts`, `evals/drivers.ts` |
| Confirmation state machine | `preview_order` creates the state; `place_order` moves it to used, in the order shown in the diagram above. A newer preview voids older ones. The Genie gates add a second machine in front: a plain yes places or cancels only what the last assistant message asked about. | `src/server/services/checkout.ts`, `src/server/agent/state.ts`, `src/server/agent/genie.ts` |
| Failover and load balancing | Model requests go to the first of `[MODEL_ID, ...GENIE_FALLBACK_MODELS]` not known to be out of quota or cooling after a per-minute 429; each model has its own minute bucket, so a busy model hands the next request to an idle one at once instead of waiting. A daily-quota 429 produced no output, so the same request moves to the next model and no tool runs twice. When all are out, the API answers `LLM_QUOTA_EXHAUSTED` (429) and the eval runner stops cleanly. Quota state is per instance and eventually consistent: one extra rejected request is the cost of a stale hint. | `chainModels` in `src/server/agent/models.ts`, `evals/resume.ts` |
| Back-of-the-envelope budget | Peak load is estimated from users, share active and calls per order (5% of 100,000, about 17 tool calls a second), then checked by measurement at that data volume. The same arithmetic bounds the one shared row: the global chat cap of 1,500 an hour is at most 0.4 writes a second. | "Scaling to 100,000 users" above, `docs/perf/2026-12-21-scale.md`, `RATE_LIMIT_CHAT_GLOBAL` |
| Sync vs async (SSE) | The agent loop is synchronous: each step needs the previous tool result, and the reply streams to the browser as it is produced. Order tracking is push, not polling: Server-Sent Events carry status changes, computed from the clock. Work the user does not wait for (tool-call logging, the token's `last_used_at`) runs after the response is sent. Order status needs no queue or worker. | `src/app/api/chat/route.ts`, `src/app/api/orders/[id]/events/route.ts`, `src/server/background.ts` |
| Statelessness | `/mcp` builds a fresh MCP server for every request and keeps no session, so any instance can serve any request and the app scales out with no session affinity. State lives in Postgres: cart, confirmations, orders, rate-limit counters. The order simulator is a function of a stored schedule and the clock, so a cold start loses nothing. | `src/server/mcp/handler.ts`, `src/core/simulator.ts` |

Considered and not used:

- **Vector database.** Allergen and diet safety needs exact field matches, and the catalogue is 3,000 dishes held in memory. A semantic answer cache would be unsafe too: an answer depends on the user's cart, profile and time, so a near match could be wrong for this user.
- **Bloom filter.** There is no large set to test for absence, and a safety check cannot accept false positives.
- **Sharding.** One Postgres handled the 100,000-user volume measured in the scaling section above. Sharding adds cross-shard transactions for the cart and confirmation locks that are single-row today.
- **Kafka or another queue.** Nothing needs a durable event stream: order status is derived from time, and the one batch job (cleanup) is a daily cron over bounded batches.

## Decisions that differ from the plan

| Plan | Built | Why |
|---|---|---|
| Genie calls `/mcp` over HTTP with a signed short-lived token | Genie calls the same MCP handler in-process | Same tools and service guardrails, no network hop, no extra secret. Chat limits replace the per-token limit. |
| `order_events` table written as transitions are observed | Status derived from the schedule on read | One source of truth; nothing to backfill or reconcile. |
| Constants for the threshold, TTL, radius and travel speed | `Rules` from validated config, defaults from the brief | Changeable per deployment without code edits; tests cover non-default values. |
| SSE checks the database every 2 seconds | Status from the clock; the database is re-read every 5 s while the stream is open, and once more before DELIVERED | Same status freshness, about 2.5 times fewer reads. A cancellation made elsewhere can take up to 5 s to appear, and the stream never ends DELIVERED for a cancelled order. |
