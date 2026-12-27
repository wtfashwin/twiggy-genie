# How Twiggy Genie is built

This page explains the whole app in plain words. Exact settings, limits, error codes and API routes are in the [reference](docs/reference/configuration.md). The docs home is [docs/README.md](docs/README.md).

## The big picture

Twiggy Genie is one Next.js app. It has three front doors, and all three lead to the same code:

- **`/mcp`** for outside AI assistants (Claude, Cursor, MCP Inspector, the graders' agent). They log in with a bearer token: a secret string that starts with `twg_`.
- **`/api/chat`** for Genie, our chat page. It uses the web login cookie.
- **`/api/*`** (REST) for the web pages: profile, cart, orders and so on. It also uses the cookie.

Behind the doors sit the **services**, which do every read and write, and the **core**, which holds the pure business rules. Data lives in **Postgres**.

```mermaid
flowchart LR
  ext["Outside AI: Claude, Cursor, MCP Inspector, graders"] -- "bearer token twg_…" --> mcp["/mcp (MCP server)"]
  web["Web pages"] -- "login cookie" --> rest["REST /api/*"]
  web -- "login cookie" --> chat["/api/chat (Genie)"]
  chat -- "calls the same MCP code, inside the app" --> mcp
  mcp --> svc["Services: browse, cart, checkout, orders, groups, tokens, users"]
  rest --> svc
  svc --> core["Core rules: safety, search, menu, ETA, prices, simulator, cleaning text"]
  svc --> db[("Postgres: Neon in production, PGlite on your computer")]
```

Because every door calls the same services, a safety rule is written once and holds for Genie, Claude, Cursor and any other client.

## Where the code lives

| Part | Folder | What it does |
|---|---|---|
| Core | `src/core` | Pure functions: safety checks, search, ETA, prices, the order simulator, text cleaning. No database, no network, no framework. Easy to test. |
| Services | `src/server/services` | Every database read and write. The user id always comes from the login, never from the request body. REST and MCP both call these. |
| MCP | `src/server/mcp` | The 18 MCP tools. Each tool has typed input and output (checked with zod). The user id reaches a tool only from the token, never from tool arguments. |
| Agent | `src/server/agent` | Genie: its instructions, the code that waits for your "yes", and which AI model to use. |
| Routes and pages | `src/app` | Thin wrappers: check the login, read the input, call a service, send the answer. Pages: home, `/chat`, `/orders`, `/profile`, `/connect`, `/group/<code>`, `/login`, `/signup`. |
| Components | `src/components` | The web interface: chat, cart panel, tool trace, order tracker, voice, location picker. |
| Settings | `src/server/config.ts` | Every setting, read and checked once when the app starts. A bad value stops the start with the setting's name. [`.env.example`](.env.example) lists them all, and a test keeps the two in step. |
| Evals | `evals/` | The script that tests Genie end to end (see the README). It has its own safety rules, so a bug in the app's rules cannot hide itself. |
| Tests | `tests/` | Unit, integration and UI tests. They run on PGlite and on real Postgres. |

## How a request flows

### An outside AI orders over MCP

1. The client sends a request to `/mcp` with `Authorization: Bearer twg_…`.
2. The server checks the token. It stores only a SHA-256 hash (a one-way fingerprint) of each token, looks the hash up, and remembers the answer for 60 seconds.
3. It checks the per-token rate limit (240 calls a minute by default).
4. It builds a fresh MCP server for this one request, tied to this user, and answers. Nothing is kept between requests ("stateless"), so any server copy can answer any request.

A typical order: `search_restaurants`, `get_menu`, `add_to_cart`, `preview_order`, the user says yes, `place_order(confirmation_id)`, `track_order`.

Small details that make real clients work:

- A body over 1 MiB is refused. The server never reads a body from a caller without a valid token.
- A client that does not accept a stream gets one plain JSON answer instead of an error.
- `GET` and `DELETE` on `/mcp` answer 405, because there is no session to open or close.
- A missing or bad token gets 401 with a JSON body.
- The server publishes no OAuth setup, so clients like Cursor keep sending the token you gave them.

### Genie answers a chat message

1. `/api/chat` checks the login cookie and loads your profile, cart and any order summary on screen.
2. **Code first.** Some messages need no AI at all:
   - You say a plain "yes" to the order summary on screen: code places the order.
   - You say "yes" but the cart changed since that summary: code tells you to ask for a new summary.
   - You say "yes" to "Cancel order …?": code cancels that order.
   - You tap "Pick this instead" under a summary: code swaps the dish and makes a new summary.
3. **Otherwise the AI model runs.** It gets only the tools it needs for this turn. It never gets `place_order`. Its `cancel_order` only asks the question; it never cancels. It also gets `ask_user` for a clarifying question.
4. When the model makes a summary, the turn stops and code writes the reply.
5. If the model changed the cart and stopped without a summary, code makes the summary itself. So a "yes" always has a real confirmation to answer.

Genie calls the same MCP code inside the app, not over the network. Same tools, same safety checks, no extra token.

Limits on a turn:

- At most 10 model steps (`GENIE_MAX_STEPS`).
- One deadline, 90 seconds by default (`GENIE_TURN_TIMEOUT_SECONDS`). After it you see: "Genie took too long to answer. Check your cart and orders before trying again." A tool already running can still finish, which is why the message points to your orders. The confirmation id works once, so a repeated "yes" can never order twice.
- The chat keeps the newest 60 messages, and the model sees the newest 40 by default (`GENIE_MAX_HISTORY_MESSAGES`).

### The web pages

The pages call the REST routes with the login cookie. A request that changes data must come from our own site, so another website cannot act with your cookie. Routes that need a real person (change password, change address) refuse an API token.

## The confirmation id, and why it lives in code

An AI model can be talked into anything, including "the user already said yes". So the "yes" cannot be something the model just claims. It has to be a real thing the server checks.

How it works:

1. `preview_order` checks the cart and creates a **confirmation id**. The id is random (120 bits), belongs to this user, and is tied to this exact cart, the delivery address, the budget and the food rules. It works once and runs out after 10 minutes. A new preview cancels every older unused id, so only the summary you last saw can place an order.
2. `place_order` refuses an id that is missing, blank, unknown, someone else's, expired, already used or out of date.
3. Above ₹2,000, or above your budget, `place_order` asks once more. The client must call it again with `reconfirmed: true` after you agree.
4. Placing is one database transaction: mark the id used, create the order, empty the cart. If two calls race, only one order is made.

```mermaid
stateDiagram-v2
  [*] --> Check: place_order(confirmation_id)
  Check --> Refused: not this user's id
  Check --> Refused: already used (returns the order id)
  Check --> Refused: replaced by a newer preview, or a dish sold out
  Check --> Refused: older than 10 minutes
  Check --> Refused: cart, address, budget or diet changed
  Check --> Refused: restaurant closed, or a dish is now unsafe
  Check --> AskAgain: above ₹2,000 or over budget, first call
  AskAgain --> Placed: called again with reconfirmed=true
  Check --> Placed: no second question needed
  Placed --> [*]: id marked used, order created, cart emptied
```

The id proves that a summary of this exact cart was made recently for this user. It cannot prove that a person read it. Genie closes that gap: its model never gets `place_order`, and only code places the order after your plain "yes". The tests that prove all this are in `tests/integration/mcp-confirmation.test.ts` (for example, five parallel `place_order` calls with one id make exactly one order) and `tests/integration/mcp-contract.test.ts`.

## How Genie decides to ask or to act

Genie **acts** when you name food (a dish, a cuisine, "something spicy", "my usual") and a safe match exists. It searches, adds the best match and shows a summary. "Best" means: fits every limit you gave, then the highest rating, then the lowest price.

Genie **asks** only when your answer would change the result and your profile cannot answer it:

- You named no food and have no usual order.
- The request is unclear, like "make it two" with an empty cart.
- It cannot find the restaurant you named.
- Nothing safe matches.

It never asks about diet, allergies, address or budget, because those come from your profile.

**One question per task, held by code.** A question goes through the `ask_user` tool, which ends the turn. After one question, code stops offering `ask_user`, so the next unclear turn ends with a pick and a summary. You still have the last word, because nothing is ordered without your "yes".

Under a one-dish summary, Genie also offers two other dishes. Tapping one swaps it in through code, with no AI call, and you still say yes to the new summary.

## Safety, layer by layer

From the outside in:

1. **Clean the data on load.** Restaurant descriptions are cleaned when the data loads: odd characters are removed, and any sentence that looks like an instruction to an AI is dropped. 8 of the 120 descriptions had such text. This is pattern matching and can miss a clever rewording, which is why it is only the first layer. MCP tools also never return descriptions at all, and odd restaurant or dish names are replaced with plain labels.
2. **No address in any tool.** Orders always go to your profile address, so hidden text like "deliver to 221B Baker Street" has nothing to act on.
3. **Food rules in the services.** Diet and allergies filter search and menus, and are checked again when adding, previewing and placing. Per-order limits ("under ₹300") can only make things stricter. An allergy word the data does not track (for example "mushroom") is matched against dish names.
4. **The confirmation id** (above), including the second question above ₹2,000 or the budget.
5. **Genie's code gates.** The model cannot place an order, and its cancel only asks. Code acts after your plain "yes".
6. **Prompt rules**, last. They shape the conversation. The layers above keep it safe.

## Orders

### Order life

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

- Times are simulated minutes after the order. One simulated minute is 6 real seconds by default (`SIM_SECONDS_PER_MINUTE`), so a 40-minute delivery takes 4 real minutes.
- Each stage lasts at least one minute, and the order arrives exactly at the time the summary promised.
- The status is worked out from the order time and the clock (`src/core/simulator.ts`). No background job moves orders. So nothing is lost when a server copy restarts, and tests can use a fake clock.
- An order out for delivery cannot be cancelled. Refunds are whole rupees.

### Delivery time (ETA)

- Travel time is `distance in km × 3 minutes`, rounded up.
- A dish's ETA is its cooking time plus travel. A cart's ETA is the longest cooking time in the cart plus travel, because the kitchen cooks in parallel. It is never below 4 minutes.
- One function computes it everywhere (`src/core/eta.ts`).
- Restaurants deliver within 15 km (`DELIVERY_RADIUS_KM`).

### Closed restaurants and sold-out dishes

- A restaurant marked closed in the data cannot take orders. It is left out of food search, and refused at add, preview and place. `place_order` reads the open flag from the database, so a restaurant closed after the preview is still refused.
- A dish can be marked sold out by an admin (`POST /api/admin/stock`, needs `ADMIN_KEY`). Sold-out dishes are left out of search, shown as sold out on menus, refused by the cart, and checked again at place time. Stock is read fresh on every request, never from a cache.

### Money

Prices are whole rupees. Menu prices include tax and delivery is free, so the order total is the sum of the dishes.

## Live order tracking

`GET /api/orders/<id>/events` pushes status changes to the browser with Server-Sent Events (a simple one-way stream from server to browser). Because the status comes from the clock, the stream sleeps until the next simulated minute. It wakes at least every 5 seconds to re-read the order, so a cancel made somewhere else shows up quickly, and it reads once more before it says DELIVERED. It closes before the server's time limit, and the browser reconnects by itself.

## Group orders

A host starts a group order and shares a link. Friends open the link, sign in, and add dishes to one shared cart.

- **One cart.** The shared cart is the host's normal cart. So the summary, the confirmation id and the ₹2,000 check work exactly as for any order. The group adds two things: who is in it, and who added what.
- **Each dish is checked against the person who added it.** A friend with a peanut allergy cannot add a peanut dish, and the host's allergy does not block a friend's dish. A friend's view of the cart shows their own dishes checked against their own profile only.
- **Only the host previews and places.** The order goes to the host's address, and the host pays. Only the host can change the order limits.
- **The link is a secret.** It holds 256 random bits, only its hash is stored, and every wrong, old or replaced code gets the same "not found" answer. The host can replace the link or turn it off.
- **Size and time.** A group holds up to 6 people (`GROUP_MAX_MEMBERS`) and closes after 120 minutes (`GROUP_LINK_TTL_MINUTES`).
- **Ending.** When the host places the order, everyone goes back to their own cart. If the host closes the group or it runs out of time, friends' dishes leave the host's cart and the host keeps their own.
- **Safe under load.** Every group write holds the host's cart lock, so two friends adding at once cannot break the count of who added what.
- Over MCP, the five `*_group_order` tools do the same. Member names are cleaned like restaurant names, because they are user text that a model may read.

## Accounts and login

- **Sign-up.** Name (optional), email and password. Steps in order: a bot check (Vercel BotID, only on Vercel, only on sign-up and login), a per-IP limit, input checks, a per-email limit, an email check, then one transaction that creates the user, profile, cart and session. The email check refuses throwaway email domains and asks DNS whether the domain can receive mail. If DNS is slow or fails, the address is let through. A new account lands on the profile page.
- **Passwords** are hashed with Argon2id, a slow hash made for passwords.
- **Sessions.** A random id in an `HttpOnly`, `SameSite=Lax` cookie, `Secure` in production. Only its SHA-256 hash is stored. It lasts 30 days.
- **Login** has three rate limits: per IP, per email and IP together, and per email across all IPs. An unknown email takes as long as a wrong password and gets the same message, so login never reveals who has an account.
- **API tokens** for your own AI are made on the `/connect` page and can be revoked there. A revoked token stops working on every server copy within 60 seconds.
- **Test tokens** from `POST /api/eval/token` make a fresh test user each time, valid for 7 days. Old test users are deleted by the daily cleanup. This route has no bot check, so the graders' tests always work.
- **Food not set yet.** Until a new user first saves a diet or allergies, the profile reads as no restriction and the app says food is not set, instead of guessing. Test users and older accounts count as set.

## Delivery address and pods

You set the address on the profile page in one of four ways: the city centre (the default), your browser's GPS (asked only when you tap the button), pasted coordinates, or a place found by typed search.

- Place search goes through our server to Photon (OpenStreetMap data). Only the typed text and the city's area are sent.
- The point must be within 15 km of a restaurant, or the save fails and tells you the nearest city and distance.
- The profile stores the point rounded to 5 decimals and its **H3 cell**. H3 splits the map into hexagons. A cell at size 8 is about one neighbourhood.
- **Pods.** Restaurants are grouped by a bigger hexagon (size 7), called a pod. To find who delivers to you, the app reads the pods around your point and then ranks by exact distance, so the answer equals checking every restaurant. With 120 restaurants this is not faster yet, but it is the way to scale to many more.
- Only a web login can change the address. An API token gets 403, and no MCP tool takes an address.
- Changing the address cancels any open summary, and each order keeps a copy of the address it was sent to.
- Genie's prompt never contains your typed address line.

## Suggestions, typing help and usual orders

- **Suggestions.** The server picks the meal from the India time (breakfast, lunch, snack or dinner) and the city's weather from Open-Meteo (free, no key). Rain favours snacks and curries, heat favours light food, cold favours comfort food. Safety, budget and open restaurants are checked first. It returns up to 3 dishes, at most one per restaurant. If the weather call fails, it uses the time alone.
- **Typing help.** When the chat page loads, it gets a list of the dishes, restaurants and cuisines you can order (314 entries for a vegetarian in Bengaluru with a peanut allergy). The browser builds a prefix tree (a word lookup structure) and suggests matches as you type, with no server call and no AI tokens.
- **Usual orders.** Up to 3 dishes from your last 50 orders, ranked by how many you ordered. Cancelled orders do not count.

## AI models

- **Any provider.** One key is enough: Groq, OpenRouter, Anthropic, OpenAI, Google, or a compatible one (DeepSeek, Mistral, xAI, Cerebras, Together, Fireworks, a local Ollama). `MODEL_ID` picks the model as `provider:model`.
- **Fallback.** `GENIE_FALLBACK_MODELS` lists backup models. When one model's daily quota is gone, or it hits its per-minute limit, the same request goes to the next one at once. A refused request produced no output, so no tool runs twice. When all are out, the chat answers `LLM_QUOTA_EXHAUSTED` (HTTP 429). The yes, cancel and swap gates still work, because they need no model.
- **Bad tool calls.** Groq sometimes rejects a malformed tool call from the model. Nothing ran, so Genie sends the same request again, at most twice.
- **Token diet.** Groq's free tier allows 8,000 tokens a minute per model, so Genie sends less: fewer tools per turn, shorter tool descriptions and smaller tool results. The first request of a turn went from 13,472 to 8,603 characters. The screen, the trace and outside MCP clients still get the full data.
- **Prompt cache.** The parts that are the same every turn (instructions and tools) come first, and the per-turn facts come last. This lets the provider reuse the repeated start. In one 19-task run on Groq, 44% of input tokens came from its cache.

## Data model

| Table | Holds | Notes |
|---|---|---|
| `users`, `profiles` | Account; diet, allergies, budget, city, address, H3 cell, when food was first set | Test users are flagged and deleted after a set number of days. |
| `sessions`, `api_tokens` | Web logins and MCP tokens | Only SHA-256 hashes are stored. |
| `restaurants`, `dishes` | The dataset | Raw and cleaned descriptions both kept. Ids kept as given (`R001`, `D0001`). |
| `sold_out_dishes` | Dishes that ran out | Kept apart from the dataset. Read fresh on every request. |
| `carts`, `cart_items` | One cart per user | `version` goes up on every change; confirmation ids are tied to it. |
| `group_orders`, `group_members`, `group_contributions` | Group orders, who is in them, who added what | The host's cart holds the sum of everyone's dishes. |
| `confirmations` | Order summaries | Single use, expire, tied to the cart version and contents. |
| `orders` | Placed orders | Copies of the items and address, total, timing, cancel and refund. |
| `tool_calls` | A log of MCP tool calls | Written after the answer is sent. Tokens are never logged. |
| `rate_limits` | Rate-limit counters | One row per key per time window. |

The database checks its own rules too (for example, diet must be one of the four values, budget must be 1 to 1,000,000). A daily job (`/api/cron/cleanup`) deletes expired sessions, tokens, confirmations, counters, old logs, old test users and expired groups, in small batches.

## Scaling to 100,000 users

**The estimate.** Say 5% of 100,000 users order in the busiest hour, one order each, about 12 tool calls per order. That is about 5,000 orders and 60,000 tool calls an hour: under 2 orders and about 17 tool calls a second on average, with bursts a few times higher.

| Concern | How Twiggy handles it |
|---|---|
| Servers | No session is kept, so any server copy answers any request. Vercel adds copies as load grows. |
| Restaurant data | 120 restaurants and 3,000 dishes held in memory on each copy. Search and menus need no database read. |
| Login checks | Token lookups use an index and are cached for 60 seconds. |
| Rate limits | One database statement per check. |
| Writes | Short transactions on one user's rows. The only row every user shares is the global chat counter, at most 0.4 writes a second. |
| Database connections | A small pool per copy, through Neon's connection pooler. |
| Growth | The daily cleanup keeps tables in proportion to active users. |

**Measured** (2026-12-21, one Apple M4 laptop, app and Postgres on the same machine, so these are per-copy numbers, not a cluster test; raw output in [docs/perf/2026-12-21-scale.md](docs/perf/2026-12-21-scale.md)):

- The database was loaded to 100,000-user size: 100,000 users, 510,000 orders, 600,000 confirmations and 2,000,000 tool-call rows.
- Every MCP tool and REST route answered in 1.4 to 5.2 ms (median), at most 6.5 ms for 95% of calls. Sign-up and login take 12 to 13 ms, mostly the password hash.
- One server copy handled about 1,000 tool calls a second with 50 clients. That is about 60 times the estimated busy-hour average.
- One order takes 44 database statements in total.
- A cold start is ready in 62 ms, and loads the restaurant data in 50 ms.
- The cleanup job deleted 529,378 confirmations, 287,670 rate-limit rows, 103,343 sessions and 9,216 old test users (with their rows) in 3.8 seconds.

Per-tool speed, one client, production build (median / 95% / slowest, in ms):

| Tool | Median | 95% | Slowest |
|---|---|---|---|
| `search_restaurants` | 3.2 | 5.7 | 8.0 |
| `get_menu` | 2.8 | 3.9 | 5.5 |
| `add_to_cart` | 3.6 | 5.0 | 7.3 |
| `view_cart` | 2.7 | 3.8 | 5.2 |
| `preview_order` | 3.3 | 4.4 | 8.1 |
| `place_order` | 3.8 | 5.5 | 9.0 |
| `track_order` | 2.7 | 3.7 | 5.2 |

In production, Neon adds a network round trip for each database statement.

**Known limits and the next step:**

- Rate limits live in Postgres. Past a few thousand requests a second, move them to Redis or the edge.
- A revoked token can work for up to 60 seconds on another server copy.
- A database statement stops after 15 seconds, so a stuck query cannot hold a request forever.
- Restaurant data is fixed per server copy. Live menu changes would need a short cache time or a change signal.
- A flood of random tokens costs one indexed read each. Blocking by IP at the edge (Vercel Firewall) is the right fix.
- Neon's free tier sleeps after 5 idle minutes, so the first request after a pause is slower.

## System design ideas used

| Idea | What Twiggy does | Where |
|---|---|---|
| Caching | Four caches, all hints, never the source of truth: restaurant data, token lookups (60 s), weather per city (30 min), and the AI provider's prompt cache. | `src/server/services/catalogue.ts`, `tokens.ts`, `weather.ts`, `src/server/agent/policy.ts` |
| Rate limiting | A sliding-window counter per IP, user, token or email, in one statement. A refusal says how long to wait (`Retry-After`). | `hitRateLimit` in `src/server/services/telemetry.ts` |
| Idempotency (safe to repeat) | A confirmation id works once, so a repeated or double-sent `place_order` never makes a second order. | `placeOrder` in `src/server/services/checkout.ts` |
| State machine | The confirmation and the order status follow fixed steps, shown in the diagrams above. | `checkout.ts`, `src/core/simulator.ts`, `src/server/agent/state.ts` |
| Failover | AI requests move to the next model when one is out of quota. | `chainModels` in `src/server/agent/models.ts` |
| Back-of-the-envelope maths | The busy-hour estimate above, then checked by measurement. | This page, `docs/perf/` |
| Push, not polling | Order status is pushed with Server-Sent Events. Logging runs after the answer is sent. | `src/app/api/orders/[id]/events/route.ts`, `src/server/background.ts` |
| Stateless servers | `/mcp` keeps no session, and order status comes from the clock, so a restart loses nothing. | `src/server/mcp/handler.ts`, `src/core/simulator.ts` |

## Trade-offs

Every choice below gave something up. This is what we chose, what it costs, and how we cover the cost.

### What we chose and what it costs

| Choice | What we gain | What it costs | How we cover it |
|---|---|---|---|
| Safety rules in server code, not only in the prompt | They hold for every client, even an agent we cannot instruct | More code and more checks per call | The checks are fast (a few ms per tool call) |
| A confirmation id that works once | No order without a fresh summary, no double orders | It proves a summary was made, not that a person read it | Genie's model never gets `place_order`; code acts on your "yes" |
| Clean injected text by pattern matching | Simple and fast | It drops some harmless sentences (any sentence about a delivery address), and a clever rewording can slip through | Five more layers; tools never return descriptions; no tool takes an address |
| Stateless `/mcp` | Any server copy answers any request; easy to scale | The server cannot push "the tool list changed" messages | The tool list never changes while running |
| Restaurant data in memory | Search and menus need no database read | A copy does not see live menu changes | The dataset is fixed; stock and the open flag at place time are read fresh |
| Token lookups cached for 60 s | Fewer database reads | A revoked token can work for up to 60 s on another copy | The wait is shown next to Revoke on `/connect` |
| Rate limits in Postgres | No extra service, free | One database statement per check | Fine for the measured load; move to Redis past a few thousand requests a second |
| Order status from the clock | No worker, nothing lost on restart, easy to test | Status cannot be changed by hand (for example "kitchen is late") | Not needed for a simulator |
| Allergies the data does not tag are matched by dish name | Users can list any allergy | A dish can contain it without saying so in its name | Genie and the summary warn the user about this |
| Email check asks DNS, and lets the address through if DNS fails | A slow DNS server never blocks a real person | A bad domain can get through while DNS is down | Rate limits and the bot check still apply |
| Sign-up says "this email already has an account" | Clear for the user, no email service needed | Someone can test whether an email is registered | A per-email limit; login never says whether an account exists |
| A Content-Security-Policy without a script rule (it sets only `frame-ancestors`, `object-src` and `base-uri`) | Next.js inline scripts keep working; no per-request nonce needed | No browser-level block on injected scripts | Framing, plugins and base-tag tricks are blocked; strict same-origin checks on every cookie write; HSTS on every page |
| Free tiers only (Vercel Hobby, Neon Free, Groq free) | Costs nothing | Neon sleeps after 5 idle minutes; Groq allows 8,000 tokens a minute per model | Token diet and model fallback; the first request after a pause is slower |
| Pods (H3 hexagons) for delivery reach | A way to scale to many more restaurants | Not faster than checking all 120 restaurants today | Same answer as a full check, proven by tests |

### Considered and not used

- **Vector database.** Allergy and diet safety needs exact matches, and 3,000 dishes fit in memory.
- **Bloom filter.** There is no huge set to test, and a safety check cannot accept false positives.
- **Sharding** (splitting the database). One Postgres handled the 100,000-user volume, and sharding would make the cart and confirmation locks harder.
- **Kafka or another queue.** Order status comes from the clock, and the only batch job is a daily cleanup.

### Decisions that changed from the first plan

| First plan | What we built | Why |
|---|---|---|
| Genie calls `/mcp` over the network with a short-lived token | Genie calls the same MCP code inside the app | Same tools and safety checks, no network hop, no extra secret. Chat rate limits replace the token limit. |
| An `order_events` table written as orders move | Status worked out from the order time and the clock | One source of truth, nothing to fix up later. |
| Fixed numbers for the ₹2,000 line, the 10-minute expiry, the radius and travel speed | Settings with those numbers as defaults | Change per deployment without code edits. Tests cover other values. |
| Live tracking reads the database every 2 seconds | Status from the clock, re-read every 5 seconds | Same freshness with about 2.5 times fewer reads. |
