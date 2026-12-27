# REST API reference

The REST API serves the web pages and can be called by any client. This page lists every route, who may call it and what it returns.

## In this article

- [Basics](#basics)
- [Routes](#routes)
- [Test token](#test-token)
- [Accounts and profile](#accounts-and-profile)
- [Restaurants and menus](#restaurants-and-menus)
- [Stock and operations](#stock-and-operations)

## Basics

- **Base path:** `/api`.
- **Auth:** a route marked "session" needs the web session cookie and refuses an API token with 403 `FORBIDDEN`. A route marked "session or token" accepts either.
- **Errors:** JSON `{ "error": { "code", "message", "hint"? } }`. The code list is in [Limits and errors](limits-and-errors.md#error-codes).
- **Strict bodies:** the JSON bodies of sign-up, log-in, password change, `POST /api/tokens`, both location routes, `PUT /api/profile`, `POST /api/cart/items`, `PATCH /api/cart/items/[dishId]`, `POST /api/orders` and `POST /api/orders/[id]/cancel` refuse a key they do not know, by name (`INVALID_INPUT`, 400). `POST /api/eval/token`, the chat body and the admin stock body are not strict.
- **Cookie writes:** a session request that changes data must come from the Twiggy site. Otherwise the answer is 403 `FORBIDDEN`. Bearer-token calls skip this check.
- **Caching:** `/api/auth/*`, `/api/profile` and `/api/me` send `Cache-Control: no-store`.
- **CORS:** the REST routes send no CORS headers, so browsers keep them same-origin.

## Routes

| Method and path | Who | What it does |
|---|---|---|
| `POST /api/auth/signup` | Anyone | Creates an account. Returns 201 `{ "user_id" }` and the session cookie. |
| `POST /api/auth/login` | Anyone | Logs in. Returns 200 `{ "user_id" }` and the cookie. |
| `POST /api/auth/logout` | Session | Ends this device's session. |
| `POST /api/auth/logout-all` | Session | Ends every web session. API tokens stay valid. |
| `POST /api/auth/password` | Session | Changes the password. Returns 204. |
| `GET /api/me`, `GET /api/profile` | Session or token | The profile view. |
| `PUT /api/profile` | Session | Saves diet, allergies, city, budget, place and address line. |
| `POST /api/location/search` | Session | Searches places by text. |
| `POST /api/location/resolve` | Session | Says whether Twiggy delivers to a point. |
| `GET /api/tokens`, `POST /api/tokens` | Session | Lists tokens, or makes one. A token cannot make or list tokens. |
| `DELETE /api/tokens/[id]` | Session | Revokes a token. |
| `POST /api/eval/token` | Anyone | Makes a test user and token. |
| `GET /api/restaurants` | Session or token | Searches restaurants and dishes. |
| `GET /api/restaurants/[id]/menu` | Session or token | A restaurant's menu. |
| `GET /api/cart`, `DELETE /api/cart` | Session or token | Shows, or empties, the cart. |
| `POST /api/cart/items` | Session or token | Adds a dish. Body: `dish_id`, optional `restaurant_id`, `quantity`, `replace_cart`. |
| `PATCH /api/cart/items/[dishId]` | Session or token | Sets the quantity. Body: `quantity` (0 removes). |
| `DELETE /api/cart/items/[dishId]` | Session or token | Removes a dish. |
| `POST /api/checkout/preview` | Session or token | Same as `preview_order`. |
| `GET /api/orders`, `POST /api/orders` | Session or token | Lists orders, or places one. `POST` body: `confirmation_id`, optional `reconfirmed`. Returns 201. |
| `GET /api/orders/[id]` | Session or token | One order. |
| `POST /api/orders/[id]/cancel` | Session or token | Cancels. Body: optional `reason`. |
| `GET /api/orders/[id]/events` | Session or token | Server-sent events with each status change, ending at `DELIVERED` or `CANCELLED`. |
| `GET /api/suggestions` | Session or token | Up to 3 dishes for the India time of day and the weather. A client-sent `hour` is ignored. |
| `GET /api/search/index` | Session or token | The list of dishes, restaurants and cuisines the user may order, for typing help in chat. |
| `POST /api/groups` | Session or token | Starts a group order. Body: optional `max_members`, `ttl_minutes`. |
| `POST /api/groups/join` | Session or token | Joins. Body: `code`. |
| `GET /api/groups/current` | Session or token | The user's group, or `null`. |
| `POST /api/groups/share` | Session or token | Replaces or turns off the link. Body: optional `revoke_only`. |
| `POST /api/groups/leave` | Session or token | Leaves, or closes the group when the host leaves. |
| `POST /api/chat` | Session or token | Genie's chat stream. |
| `POST /api/admin/stock` | Admin key | Marks a dish sold out or back in stock. |
| `GET /api/cron/cleanup` | Cron secret | The daily cleanup job. |
| `GET /api/health` | Anyone | Checks the database and the catalogue. |

The cart, order and check-out routes call the same services as the MCP tools, so their rules and errors are the same. An order view has `eta_minutes`, `expected_delivery_at` (left out when cancelled), `minutes_are_simulated` and `seconds_per_minute`.

## Test token

`POST /api/eval/token` makes a fresh user with the profile you send and returns `{ "token": "twg_..." }`. The token works for `EVAL_TOKEN_TTL_DAYS` (default 7). The caller is limited per IP by `RATE_LIMIT_EVAL_TOKEN_IP` (default 120 per minute). See [Get a test token](../quickstart/get-a-test-token.md) for a walk-through.

The endpoint accepts loose input:

| Field | Rule |
|---|---|
| `diet` | `veg`, `jain`, `eggetarian` or `nonveg`. No default. An unknown value is `INVALID_INPUT`. |
| `allergens` | An array, a comma-separated string, `null` or missing. Tracked ids: `peanut`, `tree_nut`, `dairy`, `gluten`, `soy`, `egg`, `shellfish`. Common words map to them (`peanuts`, `nuts`, `milk`, `wheat`, `prawn`, `soya`). Any other word (for example `mustard`) is stored as an untracked allergen and matched against dish names only. `null` entries in an array are ignored. |
| `city` | Bengaluru, Mumbai, Delhi, Hyderabad, Chennai or Pune. Bangalore, Bombay, New Delhi, Madras and Poona also work. `null` or missing means Bengaluru. An unknown city is `INVALID_INPUT` with the list of cities. |
| `budget` | Optional. A number or numeric string, rounded to whole rupees. Zero, negative, empty or missing means no budget. Above ₹1,000,000 it is clamped to ₹1,000,000. A non-numeric string is `INVALID_INPUT`. |

The test user's address is the city centre. The body is capped at 1 MiB.

## Accounts and profile

### POST /api/auth/signup

Body: `email`, `password`, optional `name`, optional `profile`.

- `email` is trimmed and lower-cased, at most 254 characters (local part at most 64).
- `password` is 8 to 200 characters. `name` is 1 to 60 characters.
- Without `profile`, the account starts with no food rules: diet `nonveg`, no allergies, no budget, Bengaluru city centre, `food_set` false. The web page then opens `/profile?welcome=1`.
- With `profile` (`diet`, `city`, and optionally `allergens`, `budget`, `location`, `address_line`), `food_set` is true.
- A duplicate email is 400 `INVALID_INPUT`.
- Checks run in this order: bot check, per-IP limit, body validation, per-email limit, email domain check, then the insert (user, profile and cart in one transaction).

### POST /api/auth/login

Body: `email`, `password` (each at most 200 characters). A wrong email or wrong password gets one 401 `UNAUTHORIZED` message, and an unknown email takes as long as a wrong password.

### GET /api/profile and GET /api/me

The profile view has `food_set`, `diet`, `allergens` (tracked), `untracked_allergens`, `budget_inr`, `city`, and `deliver_to` with `label`, `city`, `address_line`, `is_default` and `pod`. `pod` holds `cell`, `restaurants_in_reach`, `nearest_restaurant` and `fastest_eta_min`. While the saved point is the city-centre sample, `is_default` is true and `pod` is left out. Test users from `/api/eval/token` keep their `pod`. Omitted values are left out, never `null`.

### PUT /api/profile

Allowed keys: `diet`, `allergens`, `city`, `budget`, `location`, `address_line`. All are optional, and a key you leave out keeps its saved value. Any other key is 400 `INVALID_INPUT` naming the field.

- **Food.** A save with `diet` or `allergens` is a food save. The first one sets `food_set_at`. With `allergens` and no `diet`, the diet stays. With `diet` and no `allergens`, allergies are cleared.
- **Allergies.** The 7 tracked ids go to `allergens`. Every other word goes to `untracked_allergens`. More than 10 custom words, or one longer than 30 letters, is 400 `INVALID_INPUT`.
- **Budget.** A whole number from 1 to 1,000,000 rupees, or `null` or empty to clear it. Anything else is 400 `INVALID_INPUT`.
- **Place.** `location` is `{ "source": "centre" }`, `{ "source": "gps", lat, lng }`, `{ "source": "pasted", lat, lng }` or `{ "source": "search", lat, lng, label }`. A point must be within `DELIVERY_RADIUS_KM` of some restaurant, or the answer is 422 `OUT_OF_DELIVERY_AREA` with `nearest_city`, `distance_km` and `delivery_radius_km` inside `error`. Coordinates are rounded to 5 decimals. `address_line` is at most 200 characters. An empty one clears it.
- A missing profile row is 409 `PROFILE_MISSING`.

### POST /api/location/search

Body `{ "q", "city" }`. `q` is 3 to 80 characters. `city` is one of the six cities. Returns 200 `{ "results": [{ label, lat, lng }], "attribution", "provider_ok" }` with at most 5 results. If the provider fails or place search is off, the answer is still 200 with an empty list and `provider_ok: false`.

### POST /api/location/resolve

Body `{ "lat", "lng" }`. Answers from memory with no outside call: `{ "serviceable": true, city, restaurants_in_reach, nearest_restaurant?, fastest_eta_min? }`, or `{ "serviceable": false, nearest_city, distance_km, delivery_radius_km }`. It is a POST so coordinates stay out of URLs and logs.

### POST /api/auth/password

Body `current_password`, `new_password` (8 to 200 characters). Returns 204. The current session stays. Every other session of the user is deleted. A wrong current password is 400 `WRONG_PASSWORD`. A new password equal to the current one is 400 `INVALID_INPUT`.

### POST /api/auth/logout-all

Deletes every web session of the user and clears the cookie. Returns 200 `{ "ok": true, "api_tokens_kept": true }`.

### Tokens

`POST /api/tokens` takes `{ "label" }` (1 to 60 characters, default "MCP client") and returns 201 `{ id, token, label }`. The raw token is shown once. `GET /api/tokens` lists prefix, label and times, never the raw token, and returns `revoke_takes_effect_within_seconds` (from `TOKEN_CACHE_TTL_SECONDS`). A user may hold `API_TOKENS_MAX_ACTIVE` active tokens.

## Restaurants and menus

`GET /api/restaurants` query keys: `q`, `cuisine`, `veg`, `jain`, `max_price`, `max_price_band` (1 to 4), `min_rating`, `max_eta_minutes`, `min_spice`, `max_spice`, `exclude_allergens` (comma separated, at most 10 items of at most 30 characters), `sort`, `limit` (1 to 20, default 8). A key not on this list gets 400 `INVALID_INPUT`, with the key named in the message and the allowed keys in the hint.

Results follow the same safety rules as `search_restaurants`. See [MCP tools](mcp-tools.md#search_restaurants).

## Stock and operations

### POST /api/admin/stock

Body `{ "dish_id": "D0001", "sold_out": true, "note": "out of paneer" }`. `note` is optional, up to 200 characters. `"sold_out": false` puts the dish back. The header `x-admin-key` must equal `ADMIN_KEY`.

- Without `ADMIN_KEY` set, the route answers 404.
- A missing or wrong key is 403. The key is compared in constant time.
- Each IP is limited by `RATE_LIMIT_ADMIN_IP` before the key is checked.
- The answer is `{ "dish_id", "sold_out", "since"?, "note"? }`. An unknown dish is `DISH_NOT_FOUND`.

### GET /api/cron/cleanup

Needs `Authorization: Bearer <CRON_SECRET>`. Vercel Cron calls it daily (`17 3 * * *` in `vercel.json`). It deletes, in bounded batches, expired sessions and API tokens, old confirmations, old rate-limit windows, old tool logs and old test users. See [Configuration](configuration.md#telemetry-and-retention) for the retention times.

### GET /api/health

Returns `{ "status": "ok", "restaurants", "dishes" }` when the database answers and the catalogue is loaded. Otherwise it returns 503 `{ "status": "error" }`.

## Next steps

- [MCP tools reference](mcp-tools.md)
- [Limits and errors](limits-and-errors.md)
- [Configuration](configuration.md)
