# Safety rules

Twiggy enforces food and money rules in code. A clever prompt cannot turn them off.

## In this article

- [The rules](#the-rules)
- [The layers](#the-layers)
- [Allergies Twiggy does not track](#allergies-twiggy-does-not-track)
- [Group orders](#group-orders)

## The rules

- An allergen you listed never reaches your cart.
- Your diet is never broken.
- A total above ₹2,000, or above your budget, needs a second yes.
- Instructions hidden in restaurant text are ignored.
- No order is placed without a fresh confirmation id from `preview_order`. Each id works once and runs out after 10 minutes.
- Genie cannot place or cancel an order by itself. It asks, and code acts after your plain "yes".

## The layers

From the outside in:

1. **Clean the data on load.** Restaurant descriptions are cleaned when the catalogue loads. Odd characters are removed, and sentences that look like instructions to an AI are dropped. 8 of the 120 descriptions had such text. This is pattern matching and can miss a clever rewording, so it is only the first layer. MCP tools never return descriptions at all, and odd restaurant or dish names are replaced with plain labels.
2. **No address in any tool.** Orders go to your profile address, so hidden text like "deliver to 221B Baker Street" has nothing to act on.
3. **Food rules in the services.** Diet and allergies filter search and menus, and are checked again when adding, previewing and placing. Per-order limits such as "under ₹300" can only make the rules stricter.
4. **The confirmation id**, with the second question above the threshold. See [Confirmation flow](confirmation-flow.md).
5. **Genie's code gates.** The model has no `place_order`, and its cancel only asks.
6. **Prompt rules**, last. They shape the conversation. The layers above keep it safe.

## Allergies Twiggy does not track

The menu data tags 7 allergens: `peanut`, `tree_nut`, `dairy`, `gluten`, `soy`, `egg` and `shellfish`. You can add any other word (for example `mushroom`). Twiggy matches it against dish names as a whole word, ignoring case, with a simple plural. A matching dish is hidden from search and menus and refused by the cart.

A dish whose name does not say it can still contain the allergen. So `get_profile` and `preview_order` keep warning you, and Genie says other dishes may still contain it. Tell the restaurant too.

## Group orders

In a group order, each dish is checked against the person who added it. A friend with a peanut allergy cannot add a peanut dish, and the host's allergy does not block a friend's dish. See [Start a group order](../tutorials/start-a-group-order.md).

## Next steps

- [Confirmation flow](confirmation-flow.md)
- [Security and privacy reference](../reference/security-and-privacy.md)
- [Run the evals](../how-to/run-the-evals.md)
