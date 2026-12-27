# Architecture overview

Twiggy Genie is one Next.js app with three front doors that share one set of rules. This page gives the short version. [ARCHITECTURE.md](../../ARCHITECTURE.md) has the full detail.

## In this article

- [The three front doors](#the-three-front-doors)
- [The layers behind them](#the-layers-behind-them)
- [Why this shape](#why-this-shape)
- [Where the code lives](#where-the-code-lives)

## The three front doors

| Door | Used by | Login |
|---|---|---|
| `/mcp` | Outside AI assistants such as Claude, Cursor and MCP Inspector | A bearer token that starts with `twg_` |
| `/api/chat` | Genie, the chat page | The web session cookie |
| `/api/*` (REST) | The web pages | The web session cookie, or a token on most routes |

## The layers behind them

1. **Services** (`src/server/services`). They do every database read and write. The user id always comes from the login, never from the request.
2. **Core** (`src/core`). Pure rules with no database and no network: safety checks, search, ETA, prices, the order simulator and text cleaning.
3. **Postgres.** Neon in production, PGlite (a Postgres that runs inside the app) on your computer.

Genie calls the same MCP code inside the app, not over the network. It gets the same tools and the same safety checks as an outside assistant.

## Why this shape

- **A rule written once holds everywhere.** Every door calls the same services, so Genie, Claude and Cursor all get the same refusals.
- **Stateless `/mcp`.** Each request builds a fresh server for one user. Any server copy can answer any request. State lives in Postgres.
- **Status from the clock.** An order's status is worked out from a schedule stored at placement and the current time. No background job moves orders.

## Where the code lives

| Folder | What it holds |
|---|---|
| `src/core` | Pure rules. |
| `src/server/services` | Database reads and writes. |
| `src/server/mcp` | The 18 MCP tools. |
| `src/server/agent` | Genie: instructions, the code gates and model choice. |
| `src/app` | Routes and pages. |
| `src/server/config.ts` | Every setting, checked once at start. |
| `evals/` | The end-to-end tests of Genie. |
| `tests/` | Unit, integration and UI tests. |

## Next steps

- [Safety rules](safety-rules.md)
- [Confirmation flow](confirmation-flow.md)
- [Full architecture, data model and trade-offs](../../ARCHITECTURE.md)
