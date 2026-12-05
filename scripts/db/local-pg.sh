#!/usr/bin/env bash
# Local-only helper: make sure a throwaway Postgres 16 cluster is running and export DATABASE_URL.
# (CI uses a postgres service container instead.)  Usage: source scripts/db/local-pg.sh
if ! pg_isready -q 2>/dev/null; then
  pg_ctlcluster 16 main start 2>/dev/null || true
  for _ in $(seq 1 20); do pg_isready -q && break; sleep 0.5; done
fi
export DATABASE_URL="${DATABASE_URL:-postgresql:///nkps_test}"
