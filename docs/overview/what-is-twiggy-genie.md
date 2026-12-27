# What is Twiggy Genie?

Twiggy Genie lets you order food by talking to an AI assistant. The assistant finds a safe dish, shows you the order, and orders only after you say yes.

## In this article

- [The idea](#the-idea)
- [The three parts](#the-three-parts)
- [What you can do](#what-you-can-do)
- [Key terms](#key-terms)
- [Known limits](#known-limits)

## The idea

You say "something spicy under ₹300, no peanuts, I'm vegetarian" to Claude, Cursor or Twiggy's own chat page. The assistant searches, adds a dish and shows a summary. Nothing is ordered until you say yes.

The food and money rules run on the server, in code. They hold no matter which assistant you use.

## The three parts

It is one Next.js app with three parts.

1. **Commerce API.** The food shop: 120 restaurants and 3,000 dishes in 6 cities (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune). It has search, menus, carts and orders. A simulator moves each order from `PLACED` to `DELIVERED`.
2. **MCP server** at `/mcp`. It has 18 tools. Claude Desktop, Claude Code, Cursor and MCP Inspector can order food through it.
3. **Genie.** Twiggy's own chat page at `/chat`. It uses the same tools as any outside assistant.

All three use the same code for the rules.

## What you can do

- Sign up and set your diet (veg, Jain, eggetarian or non-veg), allergies, a default budget and a delivery address.
- Order by chat in plain words. Change your mind with "make it two" or "remove the naan".
- See each tool call in the chat, with a cart panel that updates live.
- Track your order live in the chat.
- Order your usual. Genie remembers what you order most.
- Get suggestions for the time of day and today's weather.
- Use voice input and read-aloud in Chrome. Write in Hinglish: "haan" or "theek hai" counts as yes.
- Order with friends in a group order with a shared link.
- Use your own AI. The **Connect an AI** page (`/connect`) makes a token and shows the setup.

## Key terms

| Term | Meaning |
|---|---|
| MCP | Model Context Protocol. A standard way for an AI assistant to use outside tools. |
| Tool | One action the assistant can take, such as `search_restaurants`. |
| Token | A secret string that starts with `twg_`. It lets an assistant act for one user. |
| Confirmation id | A single-use id from `preview_order`. An order needs a fresh one. |
| Genie | Twiggy's own chat agent. |
| Eval | An automatic test of the AI agent. |

## Known limits

- The latest recorded eval runs did not finish every task, because of free model quotas and time. See [Evals](../concepts/evals.md).
- Voice needs Chrome.
- More limits and trade-offs are in [ARCHITECTURE.md](../../ARCHITECTURE.md#trade-offs).

## Next steps

- [Get a test token](../quickstart/get-a-test-token.md)
- [Order food with Genie](../tutorials/order-food-with-genie.md)
- [Architecture overview](../concepts/architecture.md)
