-- M0 / 0002: core tables. Every table has: id, created_at, updated_at, created_by, deleted_at.

create table core.branches (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) > 0),
  code text not null check (code ~ '^[A-Za-z0-9_-]{1,20}$'),
  address text,
  latitude numeric(9,6) check (latitude between -90 and 90),
  longitude numeric(9,6) check (longitude between -180 and 180),
  geofence_radius_m integer check (geofence_radius_m between 10 and 5000),
  timezone text not null default 'Asia/Kolkata' check (core.is_valid_timezone(timezone)),
  letterhead_config jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz
);
create unique index branches_code_uq on core.branches (lower(code)) where deleted_at is null;

create table core.staff (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users (id) on delete restrict,
  full_name text not null check (length(btrim(full_name)) > 0),
  email text not null,
  phone text,
  employee_code text,
  active boolean not null default true,
  must_change_password boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz
);
create unique index staff_email_uq on core.staff (lower(email)) where deleted_at is null;

create table core.roles (
  id uuid primary key default gen_random_uuid(),
  key text not null check (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  display_name text not null,
  description text,
  scope text not null default 'branch' check (scope in ('global', 'branch')),
  is_system boolean not null default false,
  sort_order integer not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz
);
create unique index roles_key_uq on core.roles (key) where deleted_at is null;

create table core.permissions (
  id uuid primary key default gen_random_uuid(),
  key text not null check (key ~ '^[a-z][a-z_]*(\.[a-z][a-z_]*){1,2}$'),
  module text not null,
  description text,
  is_sensitive boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz
);
create unique index permissions_key_uq on core.permissions (key) where deleted_at is null;

create table core.role_permissions (
  id uuid primary key default gen_random_uuid(),
  role_id uuid not null references core.roles (id),
  permission_id uuid not null references core.permissions (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz
);
create unique index role_permissions_uq on core.role_permissions (role_id, permission_id) where deleted_at is null;

create table core.staff_branch_assignments (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references core.staff (id),
  branch_id uuid not null references core.branches (id),
  role_id uuid not null references core.roles (id),
  designation text,
  active_from date not null default current_date,
  active_to date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz,
  check (active_to is null or active_to >= active_from)
);
create unique index staff_assign_uq on core.staff_branch_assignments (staff_id, branch_id, role_id) where deleted_at is null;
create index staff_assign_branch_ix on core.staff_branch_assignments (branch_id);

create table core.user_permissions (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references core.staff (id),
  permission_id uuid not null references core.permissions (id),
  branch_id uuid references core.branches (id),   -- null = every branch the person belongs to
  granted_by uuid,
  expires_at timestamptz,
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz                           -- revoking a grant = soft delete
);
create unique index user_permissions_uq on core.user_permissions (staff_id, permission_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)) where deleted_at is null;

create table core.modules (
  id uuid primary key default gen_random_uuid(),
  key text not null check (key ~ '^[a-z][a-z0-9_]{1,30}$'),
  name text not null,
  description text,
  default_enabled boolean not null default true,
  sort_order integer not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz
);
create unique index modules_key_uq on core.modules (key) where deleted_at is null;

create table core.branch_modules (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references core.branches (id),
  module_id uuid not null references core.modules (id),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz
);
create unique index branch_modules_uq on core.branch_modules (branch_id, module_id) where deleted_at is null;

create table core.audit_log (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),   -- the moment the action happened
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz,
  actor_staff_id uuid,
  actor_user_id uuid,
  branch_id uuid,
  table_schema text not null,
  table_name text not null,
  row_id uuid,
  action text not null check (action in ('insert','update','delete','soft_delete','restore','view')),
  old_values jsonb,
  new_values jsonb,
  reason text
);
create index audit_log_created_ix on core.audit_log (created_at desc);
create index audit_log_table_ix on core.audit_log (table_schema, table_name, row_id);
create index audit_log_branch_ix on core.audit_log (branch_id, created_at desc);

create table core.events (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  branch_id uuid references core.branches (id),
  actor_staff_id uuid,
  payload jsonb not null default '{}'::jsonb,
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz
);
create index events_pending_ix on core.events (created_at) where processed_at is null;
create index events_type_ix on core.events (type, created_at desc);

create table core.notification_channels (
  id uuid primary key default gen_random_uuid(),
  key text not null check (key in ('in_app','push','whatsapp','email')),
  name text not null,
  enabled boolean not null default false,
  config jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz
);
create unique index notification_channels_uq on core.notification_channels (key) where deleted_at is null;

create table core.notifications (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references core.staff (id),   -- recipient
  branch_id uuid references core.branches (id),
  event_id uuid references core.events (id),
  channel text not null default 'in_app' check (channel in ('in_app','push','whatsapp','email')),
  title text not null,
  body text,
  link text,
  read_at timestamptz,
  delivery_status text not null default 'delivered' check (delivery_status in ('pending','delivered','failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz
);
create index notifications_inbox_ix on core.notifications (staff_id, created_at desc) where deleted_at is null;

create table core.files (
  id uuid primary key default gen_random_uuid(),
  r2_key text not null,
  bucket text not null check (bucket in ('nkps-private','nkps-sensitive')),
  storage_tier text not null default 'hot' check (storage_tier in ('hot','archive')),
  upload_status text not null default 'pending' check (upload_status in ('pending','ready')),
  kind text not null check (kind ~ '^[a-z][a-z0-9_]{1,40}$'),
  name text,
  mime text not null,
  size_bytes bigint not null check (size_bytes > 0),
  original_size_bytes bigint check (original_size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  owner_id uuid not null references core.staff (id),
  branch_id uuid not null references core.branches (id),
  module text,
  retention_rule text,
  archived_at timestamptz,
  thumb_file_id uuid references core.files (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz
);
create unique index files_key_uq on core.files (bucket, r2_key);
create index files_dedup_ix on core.files (bucket, branch_id, sha256) where deleted_at is null and upload_status = 'ready';
create index files_usage_ix on core.files (branch_id, module, kind) where deleted_at is null;

create table core.settings (
  id uuid primary key default gen_random_uuid(),
  key text not null check (key ~ '^[a-z][a-z0-9_.]*$'),
  value jsonb not null,
  value_type text not null check (value_type in ('number','text','boolean','list','json')),
  group_name text not null default 'general',
  description text,
  branch_id uuid references core.branches (id),     -- null = school-wide default; set = branch override
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz
);
create unique index settings_uq on core.settings (key, branch_id) nulls not distinct where deleted_at is null;

-- Generic triggers on every core table.
do $$
declare t text;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'core' and c.relkind = 'r' loop
    execute format('create trigger %I before insert or update on core.%I for each row execute function core.set_row_defaults()', t || '_defaults', t);
    execute format('create trigger %I before delete on core.%I for each row execute function core.block_hard_delete()', t || '_nodelete', t);
  end loop;
end $$;

-- audit_log is append-only: updates are never allowed; deletes only for the documented retention job.
create function core.audit_log_immutable() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and current_setting('nkps.retention_job', true) = 'on' then
    return old;
  end if;
  raise exception 'The audit log is append-only.' using errcode = 'P0001';
end $$;
create trigger audit_log_append_only before update or delete on core.audit_log
  for each row execute function core.audit_log_immutable();
