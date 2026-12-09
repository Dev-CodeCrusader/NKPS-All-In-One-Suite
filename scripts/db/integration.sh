#!/usr/bin/env bash
# Integration tests: real PostgreSQL + real PostgREST (JWT checking, RLS) + the web app's real API code and the
# files Worker's real handler. Needs a PostgREST binary: https://github.com/PostgREST/postgrest/releases
# Usage: DATABASE_URL=postgresql://... POSTGREST_BIN=/path/to/postgrest scripts/db/integration.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${DATABASE_URL:?set DATABASE_URL}"
BIN="${POSTGREST_BIN:-postgrest}"
export JWT_SECRET="integration-test-secret-at-least-32-characters-long"
export POSTGREST_URL="http://127.0.0.1:3001"

scripts/db/reset.sh >/tmp/integration-reset.log 2>&1 || { cat /tmp/integration-reset.log; exit 1; }
psql -q -v ON_ERROR_STOP=1 "$DATABASE_URL" -f scripts/integration/fixtures.sql
psql -q -v ON_ERROR_STOP=1 "$DATABASE_URL" <<'SQL'
do $$ begin
  if not exists (select from pg_roles where rolname = 'authenticator') then
    create role authenticator noinherit login password 'authpw';
  end if;
end $$;
grant anon, authenticated, service_role to authenticator;
SQL

DB_NAME=$(psql "$DATABASE_URL" -tAc "select current_database()")
DB_PORT=$(psql "$DATABASE_URL" -tAc "show port")
PGRST_DB_URI="postgres://authenticator:authpw@127.0.0.1:${DB_PORT}/${DB_NAME}" \
PGRST_DB_SCHEMAS="public,core" PGRST_DB_ANON_ROLE="anon" PGRST_JWT_SECRET="$JWT_SECRET" \
PGRST_SERVER_HOST="127.0.0.1" PGRST_SERVER_PORT="3001" PGRST_LOG_LEVEL="warn" \
  "$BIN" >/tmp/postgrest.log 2>&1 &
PGRST_PID=$!
trap 'kill $PGRST_PID 2>/dev/null || true' EXIT

for _ in $(seq 1 40); do curl -sf "$POSTGREST_URL/" >/dev/null 2>&1 && break; sleep 0.5; done
curl -sf "$POSTGREST_URL/" >/dev/null || { echo "PostgREST did not start:"; cat /tmp/postgrest.log; exit 1; }
echo "PostgREST is up"

pnpm --filter @nkps/web test:integration
pnpm --filter @nkps/worker-files test:integration
pnpm --filter @nkps/agent test:integration
