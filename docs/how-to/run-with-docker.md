# Run with Docker

Run Twiggy's database, or the whole app, in Docker. Nothing here costs money.

## In this article

- [Prerequisites](#prerequisites)
- [Start the database](#start-the-database)
- [Run the app in Docker](#run-the-app-in-docker)
- [Stop and reset](#stop-and-reset)
- [Notes](#notes)

## Prerequisites

- Docker with Compose. Docker Desktop is free for personal use, education, open-source projects and companies with fewer than 250 employees and under 10 million dollars in revenue. Otherwise use Colima, a free drop-in with the same `docker` and `docker compose` commands.
- Node 24 and pnpm, for the `pnpm db:local:*` commands.

## Start the database

`compose.yaml` has two services:

| Service | What it is | Host port |
|---|---|---|
| `db` | `postgres:17-alpine`. User, password and database are all `twiggy`. Data lives in the named volume `twiggy-db`. | `127.0.0.1:5433` (`TWIGGY_DB_PORT`) |
| `app` | The production build from `Dockerfile`, run by `pnpm start` as a non-root user. Starts only with `--profile app`. | `127.0.0.1:3200` (`TWIGGY_APP_PORT`) |

Both ports bind to 127.0.0.1, so nothing outside your machine can reach them. The `twiggy/twiggy` login is for this local container only.

1. Start the database:

   ```bash
   pnpm db:local:up
   ```

   Expected result: the database starts and the command waits until it is healthy.

2. Load the schema and the restaurants:

   ```bash
   pnpm db:local:setup
   ```

   Expected result: migrations and the catalogue are applied. It is safe to repeat.

## Run the app in Docker

1. Set the two required secrets in your shell. Each needs 16 or more characters.

   ```bash
   export EVAL_RUNNER_KEY=$(openssl rand -hex 24)
   export CRON_SECRET=$(openssl rand -hex 24)
   ```

   Compose stops with a message if either is missing. These optional settings also pass through from your shell: `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `MODEL_ID`, `GENIE_FALLBACK_MODELS`, `ADMIN_KEY` and `PUBLIC_URL`. For any other setting, add it to the `app` service's `environment` in `compose.yaml`.

2. Start the app:

   ```bash
   docker compose --profile app up --build
   ```

   Expected result: on every start the container migrates the database, loads the catalogue and fills missing H3 cells, then serves at http://127.0.0.1:3200. A failed setup stops the container instead of serving on an old schema.

Keys are never written into the image or `compose.yaml`. Compose reads them from your shell when it starts.

## Stop and reset

| Command | What it does |
|---|---|
| `pnpm db:local:down` | Stops the database and keeps the data. |
| `pnpm db:local:reset` | Stops it and deletes the volume. |

## Notes

- Use the `pnpm db:local:*` commands for database-only work. A bare `docker compose` command fails until `EVAL_RUNNER_KEY` and `CRON_SECRET` are set, because Compose checks them for every service.
- The `app` container sets `NODE_ENV=production`, so it never uses PGlite. It always talks to `db`. For development without Docker, leave `DATABASE_URL` unset and PGlite runs in-process.
- The container serves plain http but sets the Secure cookie flag. Use Chrome or Firefox to log in. Safari may drop the session cookie.
- `compose.yaml` sets `PUBLIC_URL` for the app (default `http://localhost:3200`), so `/llms.txt` prints the right address. Behind an https proxy, set `PUBLIC_URL` to the https address.

## Next steps

- [Configuration reference](../reference/configuration.md)
- [Run locally without Docker](../quickstart/run-locally.md)
- [Deploy to Vercel and Neon](deploy-to-vercel-and-neon.md)
