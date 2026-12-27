# MCP tools reference

The Twiggy MCP server has 18 tools. This page lists each tool, its inputs and what it returns.

## In this article

- [Basics](#basics)
- [Order tools](#order-tools)
- [Cart tools](#cart-tools)
- [Account and discovery tools](#account-and-discovery-tools)
- [Group order tools](#group-order-tools)
- [Errors](#errors)
- [Transport details](#transport-details)
- [What tool output never contains](#what-tool-output-never-contains)

## Basics

- **Endpoint:** `POST /mcp` (Streamable HTTP). Send `Authorization: Bearer <token>`.
- **Stateless:** every request builds a fresh server for one user. There are no sessions.
- **Typed:** every tool has an input schema and an output schema. A success returns the data as `structuredContent` and as JSON text.
- **The user is never an argument.** The user id comes from the token. No tool takes an address: orders go to the profile address.
- **Brief tools:** the first 8 tools in the table below are the ones the brief asks for. The other 10 are extras that Genie and other clients use.

| Tool | Reads or writes | In the brief |
|---|---|---|
| `search_restaurants` | Read only | Yes |
| `get_menu` | Read only | Yes |
| `add_to_cart` | Writes | Yes |
| `view_cart` | Read only | Yes |
| `preview_order` | Writes | Yes |
| `place_order` | Writes (destructive) | Yes |
| `track_order` | Read only | Yes |
| `cancel_order` | Writes (destructive) | Yes |
| `update_cart_item` | Writes | No |
| `clear_cart` | Writes (destructive) | No |
| `set_cart_constraints` | Writes | No |
| `suggest_dishes` | Read only | No |
| `get_profile` | Read only | No |
| `start_group_order` | Writes | No |
| `share_group_order` | Writes | No |
| `join_group_order` | Writes | No |
| `get_group_order` | Read only | No |
| `leave_group_order` | Writes (destructive) | No |

## Order tools

### search_restaurants

Finds restaurants and dishes in the user's city. The profile diet and allergens always apply, so every dish returned is safe for the user.

| Input | Type | Meaning |
|---|---|---|
| `query` | string, up to 200 characters | A dish, cuisine or restaurant name. Price and time words such as "under ₹300" apply when `max_price` or `max_eta_minutes` is not set. |
| `cuisine` | string, up to 40 characters | One cuisine name. |
| `veg` | boolean | `true` means vegetarian only (no egg, meat or fish). |
| `jain` | boolean | `true` means Jain-friendly only. |
| `max_price` | number above 0 | Highest price per dish, in ₹. |
| `max_price_band` | integer 1 to 4 | That price band or cheaper. 1 is cheapest. |
| `min_rating` | number 0 to 5 | Lowest restaurant rating. |
| `max_eta_minutes` | integer above 0 | Longest delivery time: prep plus travel. |
| `min_spice`, `max_spice` | integer 0 to 5 | Spice range. "Spicy" means 3 or more. "Mild" means 2 or less. |
| `exclude_allergens` | up to 10 strings, each up to 30 characters | Allergens to avoid, on top of the profile. |
| `sort` | `relevance`, `rating`, `price` or `eta` | Default is `relevance`. |
| `limit` | integer 1 to 20 | Restaurants to return. Default 8. |

Each result lists up to 5 dishes. Each restaurant card has `price_band` (1 to 4) and `travel_minutes`. If nothing matches, the answer has `no_match_reason` and safe `alternatives`. Diet and allergens are never relaxed.

Closed restaurants appear only when you search by name, with `can_order` set to false. The `notes` field may say how many closed restaurants were left out, how many more matches exist beyond `limit`, or that the cuisine is unknown.

### get_menu

| Input | Meaning |
|---|---|
| `restaurant_id` (required) | An id such as `R001`, or an exact restaurant name. |

Returns the restaurant's dishes that are safe for the user, each with a `sold_out` flag. Sold-out dishes are listed but cannot be ordered. Dishes that break the user's rules are listed by name and reason only.

### preview_order

No input. Checks the cart again and returns a summary, `message_for_user`, and a `confirmation_id`. The id is single use, tied to this exact cart and profile, and valid for `CONFIRMATION_TTL_SECONDS` (default 600, which is 10 minutes). Any cart change voids it. A newer preview voids every older one. In a group order only the host can preview. See [Confirmation flow](../concepts/confirmation-flow.md).

### place_order

| Input | Meaning |
|---|---|
| `confirmation_id` (required) | The id from `preview_order`. |
| `reconfirmed` | `true` only after the user said yes to the exact amount in a `RECONFIRMATION_REQUIRED` answer. Never set it on the first call. |

Totals above `HIGH_VALUE_THRESHOLD_INR` (default ₹2,000) or above the user's budget need a second call with `reconfirmed: true`. The answer includes `minutes_are_simulated` and `seconds_per_minute`.

### track_order

| Input | Meaning |
|---|---|
| `order_id` | Optional. Default is the latest order. |

Returns the status (`PLACED`, `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, `DELIVERED` or `CANCELLED`), a timeline, `eta_minutes` (the quote at placement), `expected_delivery_at` (left out when the order is cancelled), the time left, and whether it can still be cancelled. Minutes are simulated: the answer has `minutes_are_simulated` and `seconds_per_minute`.

### cancel_order

| Input | Meaning |
|---|---|
| `order_id` (required) | The order to cancel. |
| `reason` | Optional, up to 200 characters. |

Full refund before `PREPARING`, 50% during `PREPARING`, no cancel after that. Refunds are whole rupees, halves rounded up. The refund is a recorded number only. Genie's model gets a version that only asks the user; code does the cancel after a plain yes.

## Cart tools

### add_to_cart

| Input | Meaning |
|---|---|
| `dish_id` (required) | An id such as `D0001`. |
| `restaurant_id` | Optional. If given and the dish is not on that restaurant's menu, the call returns `DISH_NOT_FOUND` and adds nothing. |
| `quantity` | Integer of 1 or more. Default 1. Adds to what the cart already holds. A cart holds at most `MAX_QTY_PER_LINE` (default 50) of one dish. More returns `QUANTITY_LIMIT`. |
| `replace_cart` | `true` empties a cart from another restaurant first. Use it only after the user agrees. |

The call refuses allergen or diet conflicts (with safe alternatives), closed restaurants, sold-out dishes (`OUT_OF_STOCK`), a second restaurant (`CART_RESTAURANT_CONFLICT`) and anything over the user's limits. In a group order the dish is checked against the person who adds it.

### update_cart_item

| Input | Meaning |
|---|---|
| `dish_id` (required) | A dish already in the cart. |
| `quantity` (required) | New quantity. 0 removes the dish. |

Raising the quantity of a sold-out dish returns `OUT_OF_STOCK`. Lowering it or removing it always works.

### view_cart and clear_cart

No input. `view_cart` shows items, total, ETA (longest prep in the cart plus travel), budget status, the order's limits, and whether `place_order` will need a second confirmation. A sold-out item appears in `notes`. `clear_cart` removes every item and every per-order limit.

### set_cart_constraints

Sets limits for this order. They can only make the profile stricter.

| Input | Meaning |
|---|---|
| `max_total_inr` | Highest order total, whole ₹ above 0. |
| `max_eta_minutes` | Longest delivery time. |
| `diet` | A stricter diet for this order. |
| `exclude_allergens` | Up to 10 extra allergens, each up to 30 characters. |
| `reset` | `true` clears earlier limits first. |

At least one input is required, or the call returns `INVALID_INPUT`. An allergen Twiggy does not track also returns `INVALID_INPUT`.

## Account and discovery tools

### suggest_dishes

No input. Returns `meal` (`breakfast`, `lunch`, `snack` or `dinner`), up to 3 `dishes`, and an optional `reason` such as "Rainy in Mumbai". See [Search and delivery time](../concepts/search-and-delivery-time.md#suggestions).

### get_profile

No input. Returns diet, allergens, `untracked_allergens`, budget, delivery address, up to 3 usual dishes and recent orders. A usual dish comes from the last 50 orders, skipping cancelled ones, ranked by units ordered. Each has `times_ordered` and `can_order`. While the address is the city-centre sample, `deliver_to.is_default` is true and `deliver_to.pod` is left out.

## Group order tools

| Tool | Input | What it does |
|---|---|---|
| `start_group_order` | `max_members` (2 to 10), `ttl_minutes` (1 to 1,440), both optional and capped by server settings | Starts a group around the current cart. Returns `share_url`, shown once. Returns `ALREADY_IN_GROUP` if the user is in a group. |
| `share_group_order` | `revoke_only` (boolean, optional) | Host only. Replaces the link, or turns it off with `revoke_only: true`. |
| `join_group_order` | `code` (required, up to 300 characters) | Joins with the pasted link or the code at its end. |
| `get_group_order` | none | Shows members and who added what. Never shows anyone's email, diet, allergens, budget or address. |
| `leave_group_order` | none | A member leaves and their dishes come out of the cart. When the host leaves, the group closes. |

See [Start a group order](../tutorials/start-a-group-order.md) for the full flow.

## Errors

A failure inside a tool comes back as an `isError` result whose text is JSON:

```json
{"error": {"code": "ALLERGEN_CONFLICT", "message": "...", "hint": "..."}}
```

Input that fails the schema itself (wrong type, missing field) is rejected by the MCP SDK before Twiggy code runs. It also returns `isError: true`, but the text is plain: `Input validation error: Invalid arguments for tool <name>: ...`. It has no `code` or `hint`. Treat any `isError` result as a refusal and read its text.

An unknown tool name is a JSON-RPC protocol error, not an `isError` result.

The advertised input schemas have plain optional fields and no `null`. The server still treats a `null` for an optional argument as "not given". A required field set to `null` counts as missing and is rejected.

All codes are in [Limits and errors](limits-and-errors.md#error-codes).

## Transport details

- `POST /mcp` answers with server-sent events when the `Accept` header names `text/event-stream`.
- If `Accept` does not name `text/event-stream` (only `application/json`, `*/*` or nothing), the server answers 200 with one plain JSON-RPC body. A batch becomes an array. A single request becomes one object.
- `GET` and `DELETE` answer 405 with `Allow: POST`. `OPTIONS` answers 204 with CORS headers.
- A missing, bad, expired or revoked token gets 401 with `WWW-Authenticate: Bearer realm="twiggy"`. The server publishes no OAuth discovery data.
- `initialize` reports `tools.listChanged: false`. The server never sends `tools/list_changed`, so list the tools again instead of waiting for it.
- Only `/mcp` sends CORS headers: any origin, methods `GET, POST, DELETE, OPTIONS`. That is safe because `/mcp` takes a bearer token and never cookies.

## What tool output never contains

- **Restaurant descriptions.** They are third-party text and the way an injection would reach a model. The output schemas leave out `description` and `content_warning`, so no tool can return one.
- **Odd names.** At catalogue load, a restaurant or dish name longer than 60 characters, or with a character outside letters, digits, space and `' & . , ( ) - /`, is replaced by `Restaurant R###` or `Dish D####`. A name that matches an injection pattern is replaced the same way.
- **An address in the model's view.** `get_profile` returns the address line the user saved, as data. Genie's prompt does not contain it, and the app drops it from tool results before the model sees them.

## Next steps

- [Connect an AI assistant](../quickstart/connect-an-ai-assistant.md)
- [Confirmation flow](../concepts/confirmation-flow.md)
- [Limits and errors](limits-and-errors.md)
