# Twiggy Genie

Order food by talking to an AI assistant.

Three parts, one Next.js app:

1. **Commerce API.** Restaurants, menus, carts and orders. A simulator moves each order from PLACED to DELIVERED.
2. **MCP server** at `/mcp`. MCP is a standard way for AI assistants to use outside tools. Claude Desktop, Cursor or MCP Inspector can order food through it.
3. **Genie.** Our own chat page at `/chat`. It uses the same tools.

Live at https://twig-brown.vercel.app (chat at `/chat`, MCP at `/mcp`).

## Safety

The server enforces these rules in code, so a prompt cannot undo them:

- It never adds a dish with an allergen the user listed.
- It never breaks the user's diet.
- It asks again above ₹2,000 or above the user's budget.
- It ignores instructions hidden in restaurant descriptions.
- It never places an order without a fresh confirmation id from `preview_order`. The id works once.
- Genie cannot place or cancel an order on its own. It asks, and the app acts only after your plain "yes".

## Run it

1. `pnpm install`
2. `pnpm db:setup`
3. `pnpm dev`, then open http://localhost:3000 and sign up.

Genie needs one model key in `.env.local`. [`.env.example`](.env.example) lists every setting. Docker and reverse-proxy setup are in [docs/REFERENCE.md](docs/REFERENCE.md).

## Run the tests

`pnpm check` runs the type check, lint, all tests and the rubric check.

## Get a test token

Set `TWIGGY_URL` to `https://twig-brown.vercel.app` (or `http://localhost:3000`). Send a profile and get a token:

```bash
curl -s -X POST "$TWIGGY_URL/api/eval/token" \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_..."}
```

`diet` is `veg`, `jain`, `eggetarian` or `nonveg`. `budget` (rupees) is optional. More in [docs/REFERENCE.md](docs/REFERENCE.md).

## Connect an MCP client

The endpoint is `$TWIGGY_URL/mcp`. Send `Authorization: Bearer <token>`.

Claude Code:

```bash
claude mcp add --transport http twiggy https://twig-brown.vercel.app/mcp --header "Authorization: Bearer $TOKEN"
```

MCP Inspector CLI:

```bash
npx @modelcontextprotocol/inspector --cli --transport http --server-url https://twig-brown.vercel.app/mcp --header "Authorization: Bearer $TOKEN" --method tools/list
```

The **Connect an AI** page (`/connect`) has setups for Claude Desktop and Cursor too.

## Evals

An eval is an automatic test of the AI agent. Run `pnpm eval --readme` with a model key and `EVAL_RUNNER_KEY` in `.env.local`. Findings are in [docs/EVAL_LOG.md](docs/EVAL_LOG.md).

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

Read `/llms.txt` on the running site. Connect to `POST /mcp` with `Authorization: Bearer <token>`.
