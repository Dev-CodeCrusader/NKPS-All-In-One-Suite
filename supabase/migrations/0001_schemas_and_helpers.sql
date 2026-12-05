-- M0 / 0001: module schemas, privileges policy, generic row helpers.
create schema if not exists core;
create schema if not exists attendance;
create schema if not exists academics;
create schema if not exists exams;
create schema if not exists print;
create schema if not exists messaging;
create schema if not exists mail;
create schema if not exists letters;

-- Schema access. anon gets nothing: every app schema is for signed-in staff only.
do $$
declare s text;
begin
  foreach s in array array['core','attendance','academics','exams','print','messaging','mail','letters'] loop
    execute format('grant usage on schema %I to authenticated, service_role', s);
  end loop;
end $$;

-- Functions are NOT executable by PUBLIC/anon by default. PostgreSQL grants EXECUTE to PUBLIC on every new
-- function, and that built-in default can only be removed with a GLOBAL default-privileges statement (a
-- schema-scoped one has no effect). Functions that clients may call get an explicit grant to authenticated.
alter default privileges revoke execute on functions from public;
alter default privileges in schema core grant execute on functions to authenticated, service_role;

-- Standard row behaviour: created_by/created_at are set by the server, never trusted from the client.
create function core.set_row_defaults() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_staff uuid;
begin
  v_staff := core.current_staff_id();
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.updated_at := now();
    new.created_by := coalesce(v_staff, new.created_by);
    return new;
  end if;
  -- UPDATE: protect immutable columns, bump updated_at only on a real change
  new.created_at := old.created_at;
  new.created_by := old.created_by;
  if (to_jsonb(new) - 'updated_at') = (to_jsonb(old) - 'updated_at') then
    return old;
  end if;
  new.updated_at := now();
  return new;
end $$;

-- Business data is never hard-deleted (CLAUDE.md). The documented retention job opts in explicitly.
create function core.block_hard_delete() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_setting('nkps.retention_job', true) = 'on' then
    return old;
  end if;
  raise exception 'Hard delete is not allowed on %.%. Use soft delete (deleted_at).', tg_table_schema, tg_table_name
    using errcode = 'P0001';
end $$;

create function core.is_valid_timezone(p_tz text) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from pg_catalog.pg_timezone_names where name = p_tz)
$$;
