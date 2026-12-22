#!/bin/sh
# Helper for the db:local:* scripts: the compose service and the URL that reaches it from the host.
set -eu
cd "$(dirname "$0")/.."
export TWIGGY_DB_PORT="${TWIGGY_DB_PORT:-5433}"
# compose checks the app's required secrets even for db-only commands; these placeholders never reach a container.
export EVAL_RUNNER_KEY="${EVAL_RUNNER_KEY:-unused-by-the-database}" CRON_SECRET="${CRON_SECRET:-unused-by-the-database}"
URL="postgres://twiggy:twiggy@127.0.0.1:${TWIGGY_DB_PORT}/twiggy"
case "${1:-}" in
  up) docker compose up -d --wait db ;;
  setup) DATABASE_URL="$URL" exec pnpm db:setup ;;
  down) docker compose stop db ;;
  reset) docker compose down --volumes ;;
  *) echo "usage: db-local.sh up|setup|down|reset" >&2; exit 2 ;;
esac
