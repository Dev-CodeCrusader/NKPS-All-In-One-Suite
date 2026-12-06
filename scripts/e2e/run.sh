#!/usr/bin/env bash
# Browser end-to-end check of the REAL built app at phone and desktop sizes: sign-in, forced password change, menus per
# role, every admin screen at 360 px (screenshots in scripts/e2e/shots), real file upload with compression, PWA, CSP.
# Needs: a Postgres you can write to, a PostgREST binary, and a one-time `npm install` in this folder.
#   DATABASE_URL=postgresql://... POSTGREST_BIN=/path/to/postgrest scripts/e2e/run.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$HERE/../.."
: "${DATABASE_URL:?set DATABASE_URL}"
BIN="${POSTGREST_BIN:-postgrest}"
[[ -d "$HERE/node_modules/puppeteer-core" ]] || { echo "First run: cd scripts/e2e && npm install"; exit 1; }
export JWT_SECRET="integration-test-secret-at-least-32-characters-long" POSTGREST_URL="http://127.0.0.1:3001"

(cd "$ROOT/apps/web" && rm -rf "$HERE/.dist" && \
  VITE_SUPABASE_URL=http://127.0.0.1:4173 VITE_SUPABASE_ANON_KEY=anon VITE_FILES_WORKER_URL=http://127.0.0.1:4173/files \
  pnpm exec vite build --outDir "$HERE/.dist" >/dev/null)

"$ROOT/scripts/db/reset.sh" >/tmp/e2e-reset.log 2>&1 || { cat /tmp/e2e-reset.log; exit 1; }
psql -q -v ON_ERROR_STOP=1 "$DATABASE_URL" -f "$ROOT/scripts/integration/fixtures.sql"
psql -q "$DATABASE_URL" -c "do \$\$ begin if not exists (select from pg_roles where rolname='authenticator') then create role authenticator noinherit login password 'authpw'; end if; end \$\$; grant anon, authenticated, service_role to authenticator;" >/dev/null 2>&1
DB_NAME=$(psql "$DATABASE_URL" -tAc "select current_database()"); DB_PORT=$(psql "$DATABASE_URL" -tAc "show port")
PGRST_DB_URI="postgres://authenticator:authpw@127.0.0.1:${DB_PORT}/${DB_NAME}" PGRST_DB_SCHEMAS="public,core" PGRST_DB_ANON_ROLE=anon \
PGRST_JWT_SECRET="$JWT_SECRET" PGRST_SERVER_HOST=127.0.0.1 PGRST_SERVER_PORT=3001 PGRST_LOG_LEVEL=warn "$BIN" >/tmp/postgrest.log 2>&1 &
PID=$!; trap 'kill $PID 2>/dev/null || true' EXIT
for _ in $(seq 1 40); do curl -sf http://127.0.0.1:3001/ >/dev/null 2>&1 && break; sleep 0.5; done
cd "$HERE" && "$ROOT/node_modules/.bin/tsx" run.ts
