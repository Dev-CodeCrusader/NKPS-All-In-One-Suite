#!/usr/bin/env bash
# Rebuild the test database from scratch: shim -> every migration in order -> dev seed.
# Usage: DATABASE_URL=postgresql://... scripts/db/reset.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${DATABASE_URL:?set DATABASE_URL}"
PSQL=(psql -q -v ON_ERROR_STOP=1 "$DATABASE_URL")
if [[ "${RESET_DROP:-1}" == "1" ]]; then
  "${PSQL[@]}" -c "drop schema if exists core, attendance, academics, exams, print, messaging, mail, letters, auth, tests cascade; drop schema public cascade; create schema public;" >/dev/null 2>&1 || true
  "${PSQL[@]}" -c "drop publication if exists supabase_realtime" >/dev/null 2>&1 || true
fi
"${PSQL[@]}" -f supabase/tests/shim/00_supabase_shim.sql
for f in supabase/migrations/*.sql; do echo "applying $f"; "${PSQL[@]}" -f "$f"; done
[[ -f supabase/seed.sql ]] && "${PSQL[@]}" -f supabase/seed.sql
echo "database ready"
