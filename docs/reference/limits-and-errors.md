# Limits and errors

This page lists the limits Twiggy enforces and every error code with its HTTP status.

## In this article

- [Limits](#limits)
- [Rate limits](#rate-limits)
- [Error shape](#error-shape)
- [Error codes](#error-codes)
- [Data checks](#data-checks)

## Limits

| Limit | Value | Setting |
|---|---|---|
| Request body size | 1 MiB. Over it gives 413 `PAYLOAD_TOO_LARGE`. | none |
| One dish in a cart | 50 | `MAX_QTY_PER_LINE` |
| Total above which a second confirmation is needed | ₹2,000, or the user's budget | `HIGH_VALUE_THRESHOLD_INR` |
| Confirmation id lifetime | 600 seconds | `CONFIRMATION_TTL_SECONDS` |
| Delivery radius | 15 km | `DELIVERY_RADIUS_KM` |
| Shortest ETA | 4 minutes | none |
| Group size | 6 people, host included | `GROUP_MAX_MEMBERS` |
| Group link lifetime | 120 minutes | `GROUP_LINK_TTL_MINUTES` |
| Web session lifetime | 30 days | `SESSION_TTL_DAYS` |
| Test token lifetime | 7 days | `EVAL_TOKEN_TTL_DAYS` |
| Active API tokens per user | 20 | `API_TOKENS_MAX_ACTIVE` |
| Budget | whole ₹1 to ₹1,000,000 | none |
| Custom allergy words per profile | 10, each up to 30 letters | none |
| Address line | up to 200 characters | none |
| Password | 8 to 200 characters | none |
| Search results | up to 20 restaurants per call, default 8, up to 5 dishes each | none |
| Chat history kept | newest 60 messages. The model sees the newest `GENIE_MAX_HISTORY_MESSAGES` (default 40). | `GENIE_MAX_HISTORY_MESSAGES` |
| One chat message | 4,000 characters | none |
| Genie turn time | 90 seconds | `GENIE_TURN_TIMEOUT_SECONDS` |

Genie may ask one clarifying question per task. The count restarts after an order is placed or cancelled.

## Rate limits

Every limit is a sliding window kept in the database, so it holds across server instances. Each is set by an environment variable. The full list with defaults is in [Configuration](configuration.md#rate-limits).

- A refusal is HTTP 429 `RATE_LIMITED` with a `Retry-After` header.
- Per-IP limits read the caller's address only where a proxy you control sets it. Without `TRUST_PROXY=1` off Vercel, every caller shares one bucket.
- Login checks three counters before it looks at the password: per IP, per email and IP together, and per email across all IPs at five times the per-email limit.
- MCP calls are limited per token (`RATE_LIMIT_MCP_TOKEN`, default 240 per minute).

## Error shape

REST routes return JSON:

```json
{ "error": { "code": "OUT_OF_STOCK", "message": "...", "hint": "..." } }
```

Some errors carry extra fields next to `code` and `message`. For example, `OUT_OF_DELIVERY_AREA` adds `nearest_city`, `distance_km` and `delivery_radius_km`, and `CONFIRMATION_USED` adds `order_id`. MCP tools return the same JSON as text in an `isError` result. See [MCP tools](mcp-tools.md#errors).

## Error codes

| Code | HTTP | When |
|---|---|---|
| `INVALID_INPUT` | 400 | The input is wrong, or has a key the route does not know. |
| `WRONG_PASSWORD` | 400 | The current password on `/api/auth/password` is wrong. |
| `UNAUTHORIZED` | 401 | No cookie or token, a bad login, or a missing cron secret. |
| `FORBIDDEN` | 403 | A session-only route called with a token, a cookie write from another site, a wrong admin key, or a non-host acting as host. |
| `BOT_DETECTED` | 403 | BotID says the caller is not a person (sign-up and login only). |
| `NOT_FOUND` | 404 | No such route or resource. |
| `RESTAURANT_NOT_FOUND`, `DISH_NOT_FOUND`, `ORDER_NOT_FOUND` | 404 | The id does not exist, or it belongs to another user. |
| `NOT_IN_CART` | 404 | The dish is not in the cart. |
| `RATE_LIMITED` | 429 | A rate limit was hit. See `Retry-After`. |
| `PAYLOAD_TOO_LARGE` | 413 | The body is over 1 MiB. |
| `PROFILE_MISSING` | 409 | The user has no profile row. |
| `ALLERGEN_CONFLICT` | 422 | The dish has an allergen the user listed. |
| `DIET_CONFLICT` | 422 | The dish breaks the user's diet. |
| `CONSTRAINT_VIOLATION` | 422 | The cart breaks a limit for this order. |
| `OUT_OF_DELIVERY_AREA` | 422 | The place is farther than the radius from every restaurant. |
| `QUANTITY_LIMIT` | 422 | More than `MAX_QTY_PER_LINE` of one dish. |
| `SWAP_NEEDS_ONE_DISH` | 422 | A swap was asked for a cart that does not hold exactly one distinct dish. |
| `RESTAURANT_CLOSED` | 409 | The restaurant is closed. Checked at add, view, preview and place. |
| `OUT_OF_STOCK` | 409 | The dish is sold out. |
| `CART_RESTAURANT_CONFLICT` | 409 | The cart holds another restaurant's dishes. Use `replace_cart: true` after the user agrees. |
| `CART_EMPTY` | 409 | There is nothing to preview. |
| `CONFIRMATION_REQUIRED` | 422 | `confirmation_id` is empty. |
| `CONFIRMATION_NOT_FOUND` | 404 | Unknown id, another user's id, or an id that is too long. |
| `CONFIRMATION_USED` | 409 | The id already made an order. `order_id` is in the error. |
| `CONFIRMATION_EXPIRED` | 410 | The id ran out, or a newer preview or a sold-out dish voided it. |
| `CART_CHANGED` | 409 | The cart, address, budget, diet or allergens changed after the preview. |
| `RECONFIRMATION_REQUIRED` | 409 | The total is above the threshold or over budget. Ask the user, then call again with `reconfirmed: true`. |
| `CANNOT_CANCEL` | 409 | The order is out for delivery or delivered. |
| `ALREADY_CANCELLED` | 409 | The order is already cancelled. The earlier refund is returned. |
| `GROUP_NOT_FOUND` | 404 | A wrong, old, replaced or closed link, or the user is in no group. |
| `GROUP_FULL` | 409 | The group has reached its size limit. |
| `ALREADY_IN_GROUP` | 409 | The user is already in a group. |
| `GROUP_CLOSED` | 409 | The group is closed. The code exists, but no route returns it today. |
| `LLM_UNAVAILABLE` | 503 | Genie's model is not configured, or is not available on this server. |
| `LLM_QUOTA_EXHAUSTED` | 429 | Every allowed model is out of quota. Has `Retry-After`. |
| `INTERNAL` | 500 | An unexpected failure. |

## Data checks

The database refuses bad rows with CHECK constraints. The values come from the same constants the code uses, and a test keeps them equal.

| Constraint | Rule |
|---|---|
| `users_email_lower_chk` | Email is null or lower-case. |
| `profiles_budget_chk` | `budget_inr` is null or 1 to 1,000,000. |
| `profiles_lat_chk`, `profiles_lng_chk` | Latitude -90 to 90. Longitude -180 to 180. |
| `profiles_addr_line_chk` | `address_line` is null or 1 to 200 characters. |
| `profiles_h3_chk` | `h3_cell` is null or 15 lower-case hex characters. |
| `profiles_diet_chk` | Diet is `veg`, `eggetarian`, `jain` or `nonveg`. |
| `profiles_city_chk`, `restaurants_city_chk` | City is one of the six cities. |
| `profiles_allergens_chk`, `dishes_allergens_chk` | Allergens hold only the seven tracked ids. |
| `restaurants_cuisine_chk` | Cuisine is one of the eight cuisines. |
| `dishes_veg_type_chk` | `veg_type` is `veg`, `egg` or `nonveg`. |
| `cart_items_qty_chk` | Cart quantity is above 0. |
| `orders_total_chk`, `orders_refund_chk` | No negative order total or refund. |
| `confirmations_total_chk` | No negative confirmation total. |
| `dishes_price_chk` | No negative dish price. |
| `users_password_needs_email_chk` | A password hash needs an email. |

The checks from migrations 0006 and 0007 are added as `NOT VALID`: old rows are not scanned, but new and changed rows are checked. To validate old rows, see [Deploy to Vercel and Neon](../how-to/deploy-to-vercel-and-neon.md#check-existing-data-before-the-first-setup).

There is no `orders.status` column. Status is worked out from the order's schedule and the clock.

## Next steps

- [Configuration](configuration.md)
- [REST API reference](rest-api.md)
- [Security and privacy](security-and-privacy.md)
