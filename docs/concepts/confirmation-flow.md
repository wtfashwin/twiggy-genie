# Confirmation flow

An order is placed only with a confirmation id that the server made for this exact cart. This page explains why the check lives in code, and how Genie adds its own gates.

## In this article

- [Why the check lives in code](#why-the-check-lives-in-code)
- [The steps](#the-steps)
- [What place_order checks](#what-place_order-checks)
- [The second question](#the-second-question)
- [How Genie adds gates](#how-genie-adds-gates)
- [Why double submits make one order](#why-double-submits-make-one-order)

## Why the check lives in code

An AI model can be talked into anything, including "the user already said yes". So the "yes" cannot be something the model only claims. It has to be a real record that the server checks.

## The steps

1. `preview_order` checks the cart and makes a **confirmation id**. The id is random (120 bits), belongs to this user, and is tied to the exact cart, the delivery address, the budget and the food rules.
2. The id works once and runs out after `CONFIRMATION_TTL_SECONDS` (default 600, which is 10 minutes).
3. A new preview voids every older unused id. Only the summary you last saw can place an order.
4. The client shows the summary and waits for the user's explicit yes.
5. `place_order(confirmation_id)` checks the id and places the order.

The id proves that a summary of this exact cart was made recently for this user. It cannot prove that a person read it. Genie closes that gap with its own gates.

## What place_order checks

In this order:

1. The id is not empty. Empty gives `CONFIRMATION_REQUIRED`.
2. The id exists for this user. Unknown, someone else's, or too long gives `CONFIRMATION_NOT_FOUND`.
3. It has not been used (`CONFIRMATION_USED`) and was not voided or expired (`CONFIRMATION_EXPIRED`).
4. The cart, address, budget, diet and allergens are unchanged (`CART_CHANGED`).
5. The restaurant is open in the database (`RESTAURANT_CLOSED`) and every dish is still safe and in stock (`OUT_OF_STOCK` and the other refusals).
6. A second confirmation was given, if the order needs one.

Then the id is consumed, the order is created and the cart is emptied, all in one database transaction.

## The second question

If the total is above `HIGH_VALUE_THRESHOLD_INR` (default ₹2,000), or above the user's budget, the first `place_order` answers `RECONFIRMATION_REQUIRED`. The client must ask the user to confirm the exact amount. Only then can it call again with `reconfirmed: true`. The flag on the first call cannot skip the ask.

## How Genie adds gates

Genie's model never gets `place_order`. Code places the order.

| Gate | When it runs | What code does |
|---|---|---|
| Place gate | A preview is pending, the message is a plain yes, and the last reply showed that preview | Calls `place_order` with no model call. A second-confirmation request becomes a question written by code. |
| Stale yes | A yes to a preview that no longer holds | Answers: "Nothing is waiting to be placed. Your cart changed or the summary ran out, so ask Genie for a new summary." |
| Cancel gate | The model asks to cancel | Its `cancel_order` only asks "Cancel order ... Reply yes to cancel." A plain yes then makes code call the real `cancel_order`. |
| Swap gate | You tap "Pick this instead" under a one-dish summary | Swaps the dish, then makes a new preview. The old id is void. |
| Automatic preview | The model changed the cart and stopped without a preview | Calls `preview_order` itself, so a yes always has a real id to answer. |

A plain yes means a strict match: "yes but make it two" is not a yes. Hinglish yes words such as "haan" or "theek hai" count. All gates work even when the model quota is empty, because they need no model.

## Why double submits make one order

`place_order` locks the cart row, then the confirmation row. The final update only works while the id is unused. In a test, five parallel `place_order` calls with one id make exactly one order. The others get `CONFIRMATION_USED` or `CART_CHANGED`. `orders.confirmation_id` is also unique, as a last backstop.

## Next steps

- [Order food with Genie](../tutorials/order-food-with-genie.md)
- [MCP tools reference](../reference/mcp-tools.md)
- [Limits and errors](../reference/limits-and-errors.md)
