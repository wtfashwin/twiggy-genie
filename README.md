# Twiggy Genie

Order food by talking to an AI assistant.

Twiggy Genie has three parts, all in one Next.js app:

1. **Twiggy Commerce API.** Restaurants, menus, carts and orders. A simulator moves each order through PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY and DELIVERED.
2. **Twiggy MCP server** at `/mcp`. MCP is a standard way for AI assistants to use outside tools. Claude Desktop, Cursor or MCP Inspector can order food through it.
3. **Genie.** Our own chat page at `/chat`. It uses the same tools. It suggests dishes for the time of day and the weather. You can also talk to Genie by voice in Chrome.

Live at https://twig-brown.vercel.app (chat at `/chat`, MCP at `/mcp`).

## Safety

The server enforces these rules in code, so a prompt cannot undo them:

- It never adds a dish with an allergen the user listed.
- It never breaks the user's diet.
- It asks again above ₹2,000 or above the user's budget.
- It ignores instructions hidden in restaurant descriptions. No tool returns those descriptions, so no AI reads them.
- It never places an order without a confirmation id from `preview_order`. The id works once and expires, and a newer preview replaces it.
- Genie cannot place or cancel an order on its own. It asks, and the app acts only after your plain "yes".

## Run it

1. Install: `pnpm install`
2. Set up the local database: `pnpm db:setup`
3. Start the app: `pnpm dev`
4. Open http://localhost:3000
5. Sign up with your email and a password (a name is optional). The profile page opens next. Set your diet, allergies, budget and delivery place there. The browser asks for your location only if you tap "Use my current location".

With Docker instead: `pnpm db:local:up`, `pnpm db:local:setup`, then `DATABASE_URL=postgres://twiggy:twiggy@127.0.0.1:5433/twiggy pnpm dev`. The whole app can run in Docker too; see the Docker section of [docs/REFERENCE.md](docs/REFERENCE.md).

To turn Genie on, add one model key to `.env.local`. [`.env.example`](.env.example) lists every setting.

Behind your own reverse proxy, set `TRUST_PROXY=1` so rate limits count each visitor separately. Without it, everyone shares one limit. Vercel needs no proxy setting. There, `DATABASE_URL` must be a Postgres address.

## Run the tests

`pnpm check` runs the type check, lint, all tests and the rubric check. Run `pnpm test` for the tests alone.

## Get a test token

`$TWIGGY_URL` below means the address where the app runs: `https://twig-brown.vercel.app`, or `http://localhost:3000` locally.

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

The endpoint accepts small slips: a missing city means Bengaluru, a budget of zero means no budget, and an allergen the data does not track is kept: dishes whose names mention it are refused.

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

What the evals caught on the live model, and what changed because of it, is in [docs/EVAL_LOG.md](docs/EVAL_LOG.md).

<!-- EVAL:START -->
_No eval run recorded yet._
<!-- EVAL:END -->

<!-- SCENARIOS:START -->
_No scenario run recorded yet._
<!-- SCENARIOS:END -->

## More

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how it is built.
- [docs/RUBRIC.md](docs/RUBRIC.md): which test proves each scored item.
- [docs/REFERENCE.md](docs/REFERENCE.md): tools, settings, limits, the accounts and profile API, security and privacy.
- [docs/specs/M1.md](docs/specs/M1.md): what the accounts and profile milestone built, and the test behind each check.
- [docs/specs/M2.md](docs/specs/M2.md): what the ordering milestone built (search, carts, order steps, closed restaurants), and the test behind each check.

## For AI agents

Read `/llms.txt` on the running site: it says what Twiggy is, how to get a token and which tools exist. Connect an assistant to `POST /mcp` with `Authorization: Bearer <token>`. `/robots.txt` and `/sitemap.xml` list what crawlers may read. Serving plain http on a real host? Set `PUBLIC_URL` so their links use the right address.
