# Search and delivery time

This page explains how Twiggy searches, how it works out delivery time, how orders move through their stages, and how it suggests dishes.

## In this article

- [Search](#search)
- [Delivery time](#delivery-time)
- [Order stages](#order-stages)
- [Closed restaurants and sold-out dishes](#closed-restaurants-and-sold-out-dishes)
- [Suggestions](#suggestions)
- [Typing help](#typing-help)

## Search

- Search covers 120 restaurants and 3,000 dishes in 6 cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune.
- It runs in your city and always applies your diet and allergens first. Every dish returned is safe for you.
- Filters: cuisine, veg, Jain, price, price band (1 to 4), rating, delivery time and spice. See [MCP tools](../reference/mcp-tools.md#search_restaurants).
- If nothing matches, the answer says why (`no_match_reason`) and offers safe `alternatives`. Diet and allergens are never relaxed.
- The server search is a plain scan of the catalogue. It takes about 0.8 ms for all 3,000 dishes, so it needs no index.

## Delivery time

- **Travel** is `distance in km × TRAVEL_MINUTES_PER_KM` (default 3), rounded up.
- **A dish's ETA** is its prep time plus travel.
- **A cart's ETA** is the longest prep time in the cart plus travel, because the kitchen cooks in parallel. So a cart's ETA can be longer than the quote for one of its dishes.
- **Minimum.** An ETA is never below 4 minutes.
- **Radius.** A restaurant delivers within `DELIVERY_RADIUS_KM` (default 15).
- One function (`src/core/eta.ts`) computes it everywhere.

## Order stages

An order moves `PLACED`, `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, `DELIVERED`.

| Stage | Starts at (simulated minute) |
|---|---|
| `ACCEPTED` | 1 |
| `PREPARING` | 2 |
| `OUT_FOR_DELIVERY` | the larger of prep time and 3, and at least one minute before the end |
| `DELIVERED` | the larger of prep time plus travel, and 4 |

- One simulated minute is `SIM_SECONDS_PER_MINUTE` real seconds (default 6). A 40-minute delivery plays in 4 real minutes.
- Every stage lasts at least one simulated minute, and delivery lands on the ETA the preview quoted.
- Status is worked out from the schedule fixed at placement and the clock. Nothing is lost if a server restarts.
- A cancel refunds 100% in `PLACED` and `ACCEPTED`, and 50% in `PREPARING`. An order out for delivery cannot be cancelled. Refunds are whole rupees, halves rounded up.
- `GET /api/orders/[id]/events` streams each change with server-sent events. It wakes at least every 5 seconds (`TRACKING_RECHECK_SECONDS`) and closes before the server's time limit. The browser reconnects by itself.

## Closed restaurants and sold-out dishes

- **Closed** means the dataset's `is_open` is false. `open_hours` is display text and never decides. A closed restaurant is left out of food and cuisine search. A name search shows it as not orderable. It is refused at add, preview and place, and left out of suggestions. `place_order` reads the flag from the database, so a restaurant closed after the preview is still refused.
- **Sold out** is set by an operator through `POST /api/admin/stock`. Search and suggestions leave sold-out dishes out. `get_menu` lists them with `sold_out: true`. The cart refuses them, and `place_order` checks stock again. Stock is read from the database on every request, never from a cache.

## Suggestions

`suggest_dishes` and `GET /api/suggestions` return up to 3 dishes.

- **Meal.** The server picks it from the India hour (`Asia/Kolkata`): 05 to 10 breakfast, 11 to 15 lunch, 16 to 18 snack, otherwise dinner. The browser's clock is not used.
- **Safety first.** Diet, allergens, open restaurants, the delivery radius, your budget and the cart's limits are applied before ranking.
- **Weather.** It comes from Open-Meteo, one request per city with a 1.5 second timeout. Rain (more than 0.1 mm, or a drizzle, rain, shower or thunderstorm code) favours snack, fried and curry dishes. Heat (32 °C or more) favours light and healthy dishes. Cold (18 °C or less) favours curry, comfort and paratha dishes. If the weather call fails, the answer uses the time of day alone.
- **Ranking.** Weather fit, then rating, then ETA. At most one dish per restaurant.
- `reason` (for example "Rainy in Mumbai") appears only when a dish that fits the weather made the list.

## Typing help

When the chat page loads, it gets one list (`GET /api/search/index`) of the dishes, restaurants and cuisines you can order. The browser builds a prefix tree and suggests matches as you type, so typing sends no request and uses no model tokens. The list holds only dishes you may order now. A dish that sells out afterwards can still be suggested until the page reloads. The cart and order tools check stock again.

## Next steps

- [MCP tools reference](../reference/mcp-tools.md)
- [Configuration](../reference/configuration.md#business-rules)
- [Order food with Genie](../tutorials/order-food-with-genie.md)
