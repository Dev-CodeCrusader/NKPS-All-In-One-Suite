#!/usr/bin/env bash
# Rebuild the database, run the "no table without RLS" check, then the RLS test suite.
# Usage: DATABASE_URL=postgresql://... scripts/db/test.sh
set -uo pipefail
cd "$(dirname "$0")/../.."
: "${DATABASE_URL:?set DATABASE_URL}"
scripts/db/reset.sh >/tmp/db-reset.log 2>&1 || { cat /tmp/db-reset.log; echo "migrations failed"; exit 1; }
echo "migrations applied cleanly on an empty database"
scripts/db/check-rls.sh || exit 1
out=$(psql -q -tA -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/tests/rls.sql 2>&1)
status=$?
echo "$out" | grep -E 'FAIL|ERROR|DETAIL|CONTEXT|LINE|HINT' | sed 's/^psql:[^ ]* //' 
passed=$(echo "$out" | grep -c 'NOTICE:  ok')
if [[ $status -ne 0 ]] || ! echo "$out" | grep -q 'ALL RLS TESTS PASSED'; then
  echo "RLS tests FAILED after $passed passing checks"; exit 1
fi
echo "RLS tests passed: $passed checks"
