#!/usr/bin/env bash
# CI guard: fails if any table in any app schema lacks Row Level Security, or lacks the standard columns.
# Usage: DATABASE_URL=postgresql://... scripts/db/check-rls.sh
set -euo pipefail
: "${DATABASE_URL:?set DATABASE_URL}"
SCHEMAS="'core','attendance','academics','exams','print','messaging','mail','letters'"

no_rls=$(psql "$DATABASE_URL" -tAq -c "
  select n.nspname || '.' || c.relname
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ($SCHEMAS) and c.relkind in ('r','p') and not c.relrowsecurity
  order by 1")

no_std=$(psql "$DATABASE_URL" -tAq -c "
  select n.nspname || '.' || c.relname || ' (missing ' || string_agg(req.col, ', ') || ')'
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  cross join (values ('id'),('created_at'),('updated_at'),('created_by'),('deleted_at')) as req(col)
  where n.nspname in ($SCHEMAS) and c.relkind in ('r','p')
    and not exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = req.col and not a.attisdropped)
  group by n.nspname, c.relname order by 1")

# Functions in app schemas must never be executable by PUBLIC/anon (PostgreSQL's default for new functions).
open_fn=$(psql "$DATABASE_URL" -tAq -c "
  select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ($SCHEMAS) and has_function_privilege('anon', p.oid, 'execute')
  order by 1")

status=0
if [[ -n "$open_fn" ]]; then echo "ERROR: functions executable by PUBLIC/anon:"; echo "$open_fn" | sed 's/^/  - /'; status=1; fi
if [[ -n "$no_rls" ]]; then echo "ERROR: tables without Row Level Security:"; echo "$no_rls" | sed 's/^/  - /'; status=1; fi
if [[ -n "$no_std" ]]; then echo "ERROR: tables missing standard columns:"; echo "$no_std" | sed 's/^/  - /'; status=1; fi
total=$(psql "$DATABASE_URL" -tAq -c "select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ($SCHEMAS) and c.relkind in ('r','p')")
[[ $status -eq 0 ]] && echo "OK: all $total app tables have RLS and the standard columns; no function is open to PUBLIC/anon."
exit $status
