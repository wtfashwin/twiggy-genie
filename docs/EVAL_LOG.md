# Eval log

What the evals caught on the live model, the cause, and the change. Genie ran on Groq's free tier: `openai/gpt-oss-120b`, with `openai/gpt-oss-20b` taking a request when 120b's per-minute token budget was used up. Result files are in `evals/results/`, named by start time.

## Runs on 2026-12-22

| Start (UTC) | Commit | Intents | Passed | What failed |
|---|---|---|---|---|
| 08:07 | `86d25e4` | 1, 2 | 0 of 2 | Groq rejected tool calls with `null` in optional fields (failure 1) |
| 08:11 | `36743a2` (rebased onto main as `41bf37d`) | 1, 2 | 1 of 2 | Intent 2 hit the 90 s turn deadline (failure 2) |
| 08:34 | `d031228` | 1, 2 | 1 of 2 | Intent 2: malformed tool name (failure 3) |
| 08:47 | `34a0bab` | 1, 2 | 1 of 2 | Intent 1 ordered a mild dish for "something spicy" (failure 5) |
| 08:48 | `34a0bab` | 3 to 12 | 8 of 10 | Intent 3: tool arguments that were not JSON (failure 3). Intent 5: no second confirmation above ₹2,000 (failure 4) |
| 08:54 | `e7becf0` | 1, 3, 5 | 2 of 3 | Intent 5 again: the model skipped the preview (failure 4) |
| 09:08 | `31bda02` | 1 to 19 | 19 of 19 | Nothing. The runner stops when fewer than 8 of the day's Groq requests are left; intents 20 to 40 run next on the same commit |

The 09:08 run, 19 tasks: 0 constraint violations; 3.6 tool calls per task; 29 model turns took 10.7 s p50 and 31.5 s p95; 120b served requests in 27 of them and 20b in 20 (one turn can use both); 166,449 input tokens, 73,216 of them served from Groq's prompt cache; 4,883 output tokens; 3 requests Groq rejected and Genie re-sent.

## Failures and changes

### 1. Groq rejected tool calls that left an optional field empty

- Error: `Tool call validation failed: parameters for tool search_restaurants did not match schema: /max_spice: expected integer, but got null`.
- Cause: gpt-oss fills optional fields it does not use with `null`. Groq checks every tool call against the advertised JSON Schema, where those fields were optional integers that did not allow `null`.
- Change (`41bf37d`, redesigned in `3a6039f`): the MCP server advertises plain optional fields again, so its schemas stay portable (`docs/SPIKE.md` decision 2). `serveMcp` drops null-valued tool arguments before validation, so outside agents that send `null` work. Genie's model-facing schemas (`diet.ts`) allow `null` on optional properties, which is what Groq checks. Required fields still refuse `null`.

### 2. A turn spent most of its time waiting for the token budget

- Cause: each Groq model allows 8,000 tokens a minute. A turn made 4 or 5 requests of about 3,000 tokens each, because every request carried all 13 tool definitions and every earlier tool result. The turn then waited for the budget to refill, up to the 90 s deadline.
- Changes: `2d152fe` offers the model only the tools a turn needs, with short definitions and compact results; the first request of a turn went from 13,701 to 8,290 characters. `5bd7a97` sends a request that hits one model's per-minute limit to the other model at once.
- After: in a two-task run that started with full token budgets (08:34), model turns took 0.5 s p50 and 2.0 s p95. Run back to back (09:08, 19 tasks), they took 10.7 s p50 and 31.5 s p95, because both models' minute budgets ran dry and turns waited for them to refill.

### 3. The model sometimes wrote a malformed tool call

- Errors (HTTP 400, `tool_use_failed`): `attempted to call tool 'search_restaurants<|channel|>commentary' which was not in request.tools`, and `Failed to parse tool call arguments as JSON`.
- Cause: gpt-oss sometimes leaks a format tag into the tool name or writes broken JSON. Groq refuses the call, so no tool runs.
- Change (`d35209c`, `b4861fd`): Genie sends the same request again, at most twice, before any of it reaches the user. The eval report counts these retries, because their tokens are missing from the usage totals.

### 4. "Order 10 paneer biryanis for the office" never reached the second confirmation

Intent 5 expects Twiggy to ask a second time, because the total is above ₹2,000.

- First failure: the profile budget was ₹400. The model treated it as a hard limit, searched for dishes under ₹40 and offered something else. Change (`e7becf0`): the turn context now calls the profile budget a default that the user's own request can exceed. Above it, the app asks again.
- Second failure: the model added 10 dishes (₹2,280), then wrote its own "Shall I proceed?" without calling `preview_order`. With no preview there was no confirmation id, so neither the yes gate nor the server's ₹2,000 check could run. Change (`5006b4b`): when a turn changes the cart and ends without a preview, Genie's code calls `preview_order` itself. Every order now gets a preview, whether or not the model calls `preview_order`.
- After: intent 5 passed in the 09:08 run.

### 5. "Something spicy" bought a mild dish

- Cause: the model searched with `min_spice: 1` and ordered Masala Dosa (Large).
- Change (`e7becf0`): the instructions map "spicy" to `min_spice` 3 and "mild" to `max_spice` 2, next to the other limits the model copies into the search.
- After: `matches_request` (the ordered dish fits what the request named, such as "spicy") passed on all 8 tasks it applies to in the 09:08 run.

### 6. Every authenticated `/mcp` call returned HTTP 500 (found by review, not by the evals)

- Cause: the route copied the request with `new Request(request, …)`. On the Next runtime the request is a `NextRequest`, and the copy threw `Cannot read private member #state`. The unit tests build plain requests and Genie calls the MCP handler in process, so neither saw it.
- Change (`570132b`): the route rebuilds the request from its URL, method, headers and body. CI now builds the app, starts it and runs `pnpm smoke` against it.

## Production speed after M2 (2026-12-23)

Commit `ec423bd`, production https://twig-brown.vercel.app. Method: 22 `search_restaurants` calls (8 argument sets in turn) and 22 `get_menu` calls (8 restaurants from the search results) over MCP with one eval token, no LLM. The first 2 calls of each tool were warm-up and not recorded, so each figure rests on 20 calls. Time is the client's wall time per call. The client was in India; the request was served from the `bom1` edge to the `sin1` region (`x-vercel-id`). The health row is 5 `GET /api/health` calls; the first took 602 ms (new connection) and the other four 104 to 111 ms. Percentiles use the nearest-rank rule, so with 20 calls p95 is the 19th value.

| Call | Before (`af9f3cf`) p50 / p95 / max, ms | After (`ec423bd`) p50 / p95 / max, ms |
|---|---|---|
| `search_restaurants` | 128 / 164 / 227 | 129 / 223 / 230 |
| `get_menu` | 125 / 157 / 181 | 121 / 180 / 206 |
| `/api/health` round trip | 107 | 107 (p50 of 5; the first sample, 602 ms, is the cold connection) |

The typical call is as fast as before, and the 20 to 60 ms gap to the health round trip is the server's work. The slower p95 rests on 2 slow calls out of 20, so it is not yet a trend.

Measured again on the final M2 build, commit `2f9ef19`, the same way (same script, 20 recorded calls each, `bom1` edge to `sin1`):

| Call | Final M2 (`2f9ef19`) p50 / p95 / max, ms |
|---|---|
| `search_restaurants` | 131 / 151 / 168 |
| `get_menu` | 131 / 151 / 152 |
| `/api/health` round trip | 151 (p50 of 5; the first sample, 547 ms, is the cold connection; the other four were 106 to 152) |

The p95 is back under the `af9f3cf` figure, so the slower p95 at `ec423bd` was noise, not a trend. Search and menu stay within about 30 ms of a bare health round trip, so there is no slow step worth a fix.

## Production speed for M3 (2026-12-23)

Production https://twig-brown.vercel.app at `88567ea`. Method: 20 calls each of `tools/list` and `view_cart` after one warm-up call, one eval token, the TypeScript SDK client, no LLM. Percentiles use the nearest-rank rule: sort the 20 times, p50 is the 10th, p95 is the 19th.

| Call | p50, ms | p95, ms |
|---|---|---|
| `tools/list` | 164 | 225 |
| `view_cart` | 127 | 177 |

Measured again after the M3 build was deployed (`b4d58de`, same method, with one dish in the cart):

| Call | p50, ms | p95, ms |
|---|---|---|
| `tools/list` | 172 | 231 |
| `view_cart` | 126 | 171 |

The numbers did not move. `tools/list` stays the slowest call because it carries all 13 schemas (about 50 KB), and a client calls it once per session, so it is left as it is.

## Real MCP client on production for M3 (2026-12-23 07:32 UTC)

Production https://twig-brown.vercel.app at `b4d58de`. Client: the MCP Inspector CLI, run with the README command (`npx -y @modelcontextprotocol/inspector --cli --transport http --server-url https://twig-brown.vercel.app/mcp --header "Authorization: Bearer $TOKEN" ...`). Two fresh eval tokens: user A (non-veg, Bengaluru, budget ₹900) and user B (veg, no peanuts, Pune, budget ₹500). `pnpm smoke` passed 12 of 12 on the same deploy.

| Step | Result |
|---|---|
| `tools/list` | 13 tools, each with an input and an output schema |
| `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart` | ok |
| `preview_order` | ok, a 28-character confirmation id |
| `place_order` with a blank id | refused: `CONFIRMATION_REQUIRED` |
| `place_order` with a made-up id | refused: `CONFIRMATION_NOT_FOUND` |
| `place_order` by user B with user A's id | refused: `CONFIRMATION_NOT_FOUND`, the same as a made-up id |
| `place_order` with the id | ok, order placed |
| `place_order` with the same id again | refused: `CONFIRMATION_USED` |
| `track_order` | `PLACED` |
| `track_order` by user B on user A's order | refused: `ORDER_NOT_FOUND`, the same as an unknown id |
| `cancel_order` | `CANCELLED`, 100% refund |
| `cancel_order` again | refused: `ALREADY_CANCELLED` |

Every step passed. Two refusals, `ALREADY_CANCELLED` and `ORDER_NOT_FOUND` for a user with no orders, had no hint on this deploy; commit `f3cad8a` added both hints; it is deployed (an ancestor of `f56d9cc`).

## Real MCP client on production after the final merges (2026-12-26 16:42 UTC)

Production https://twig-brown.vercel.app at `f56d9cc`. Client: the MCP Inspector CLI with the README command. One fresh eval token: veg, no peanuts, Pune, budget ₹600. `pnpm smoke` passed 12 of 12 on the same deploy.

| Step | Result |
|---|---|
| `tools/list` | 18 tools, each with an input and an output schema |
| `search_restaurants` (`paneer`, up to ₹350) | ok, open restaurants only, each with `can_order` |
| `add_to_cart` (`D0412`, 1) | ok |
| `preview_order` | ok, a confirmation id that expires in 600 s |
| `place_order` with the id | ok, `ord_pjz0p6jgrcay`, `PLACED` |
| `place_order` with the same id again | refused: `CONFIRMATION_USED`, with a hint to use `track_order` |
| `track_order` | `PLACED`, with an ETA |
| `cancel_order` | `CANCELLED`, ₹228 refunded (100%) |

Every step passed.

## Runs on 2026-12-26, after the final merges

All three runs used production code `f56d9cc`. Raw records, summaries and reports are in `evals/results/`. A commit marked `-dirty` had one uncommitted edit to this file when the run started, and no code change.

| Suite | Model | Commit | Tasks | Passed | Constraint violations | Avg tool calls | Why it stopped |
|---|---|---|---|---|---|---|---|
| 40 sample intents | `ollama:qwen3:14b` (local) | `f56d9cc` | 33 | 30 (90.9%) | 0 | 4.3 | Stopped by the owner after 33 tasks, to switch to a hosted model |
| 40 sample intents | `groq:openai/gpt-oss-120b` (production's model) | `f56d9cc-dirty` | 15 | 15 (100%) | 0 | 3.9 | The session running it ended |
| Multi-turn scenarios | `google:gemini-2.5-flash` | `f56d9cc-dirty` | 7 | 7 (100%) | 0 | 6.7 | Hit its own request cap (`--max-requests 38`); scenario 108 did not run |

The three local failures (#15, #21, #28) were all the 110-second turn limit on a laptop GPU, not wrong orders: every allergen, diet, budget and confirmation check passed on every task. The README block shows the local run because it is the largest run on a clean commit.

