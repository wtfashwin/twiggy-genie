# Twiggy Genie

Order food by talking to an AI assistant.

Twiggy Genie has three parts, all in one Next.js app:

1. **Twiggy Commerce API.** Restaurants, menus, carts and orders. A simulator moves each order through PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY and DELIVERED.
2. **Twiggy MCP server** at `/mcp`. MCP is a standard way for AI assistants to use outside tools. Claude Desktop, Cursor or MCP Inspector can order food through it.
3. **Genie.** Our own chat page at `/chat`. It uses the same tools. It suggests dishes for the time of day. You can also talk to Genie by voice in Chrome.

## Safety

The server enforces these rules in code, not only in prompts:

- It never adds a dish with an allergen the user listed.
- It never breaks the user's diet.
- It asks again above ₹2,000 or above the user's budget.
- It ignores instructions hidden in restaurant descriptions.
- It never places an order without a confirmation id from `preview_order`. The id works once and expires.

## Run it

1. Install: `pnpm install`
2. Set up the local database: `pnpm db:setup`
3. Start the app: `pnpm dev`
4. Open http://localhost:3000

To turn Genie on, add one model key to `.env.local`. [`.env.example`](.env.example) lists every setting.

## Run the tests

`pnpm check` runs the type check, lint, all tests and the rubric check. Run `pnpm test` for the tests alone.

## Get a test token

`$TWIGGY_URL` below means the address where the app runs, for example `http://localhost:3000`.

Send a profile and get a token back:

```bash
curl -s -X POST "$TWIGGY_URL/api/eval/token" \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_..."}
```

- `diet` is `veg`, `jain`, `eggetarian` or `nonveg`.
- `allergens` is a list, for example `["peanut"]`.
- `city` is the city to order in.
- `budget` is in rupees. It is optional.

## Connect an MCP client

Use the endpoint `$TWIGGY_URL/mcp` and send the header `Authorization: Bearer <token>`.

Example for Cursor:

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "https://YOUR-HOST/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

The app has a **Connect an AI** page at `/connect` with ready-made setups for other clients.

## Evals

An eval is an automatic test of the AI agent. Start the app with a model key and `EVAL_RUNNER_KEY` in `.env.local`, then run `pnpm eval --readme`. It writes the results below. Add `--suite scenarios` for the multi-turn conversations.

<!-- EVAL:START -->
_No eval run recorded yet._
<!-- EVAL:END -->

<!-- SCENARIOS:START -->
_No scenario run recorded yet._
<!-- SCENARIOS:END -->

## More

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how it is built.
- [docs/RUBRIC.md](docs/RUBRIC.md): which test proves each scored item.
- [docs/REFERENCE.md](docs/REFERENCE.md): tools, settings, limits and other detail.
