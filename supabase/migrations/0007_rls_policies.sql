-- M0 / 0007: Row Level Security on every table. The client is never trusted.
-- Template: read if the row's branch is one of the caller's (IT Admin and Chairman: all branches);
-- write only with the matching permission. Soft-deleted rows are filtered by the API layer (deleted_at is null).

do $$
declare t text;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'core' and c.relkind = 'r' loop
    execute format('alter table core.%I enable row level security', t);
  end loop;
end $$;

-- Privileges: no DELETE for anyone (soft delete only); append-only and RPC-only tables get no direct writes.
grant select, insert, update on all tables in schema core to authenticated;
grant all on all tables in schema core to service_role;
grant select on core.storage_usage to authenticated;
revoke insert, update, delete on core.audit_log from authenticated;
revoke insert, update, delete on core.events from authenticated;
revoke insert, update, delete on core.files from authenticated;
revoke insert, update, delete on core.permissions from authenticated;
revoke insert, delete on core.notifications from authenticated;
revoke update on core.notifications from authenticated;
grant update (read_at) on core.notifications to authenticated;

-- branches
create policy branches_select on core.branches for select to authenticated
  using (id in (select core.user_branch_ids()));
create policy branches_insert on core.branches for insert to authenticated
  with check (core.has_permission('core.branches.manage'));
create policy branches_update on core.branches for update to authenticated
  using (core.has_permission('core.branches.manage', id)) with check (core.has_permission('core.branches.manage', id));

-- staff
create policy staff_select on core.staff for select to authenticated
  using (id = core.current_staff_id() or core.can_view_staff(id));
create policy staff_insert on core.staff for insert to authenticated
  with check (core.has_permission('core.staff.manage'));
create policy staff_update on core.staff for update to authenticated
  using (core.has_permission('core.staff.manage')) with check (core.has_permission('core.staff.manage'));

-- staff_branch_assignments
create policy assignments_select on core.staff_branch_assignments for select to authenticated
  using (staff_id = core.current_staff_id() or core.has_permission('core.staff.view', branch_id));
create policy assignments_insert on core.staff_branch_assignments for insert to authenticated
  with check (core.has_permission('core.staff.manage', branch_id));
create policy assignments_update on core.staff_branch_assignments for update to authenticated
  using (core.has_permission('core.staff.manage', branch_id)) with check (core.has_permission('core.staff.manage', branch_id));

-- roles, permissions, role_permissions: readable by any signed-in staff (the UI needs them); roles editable by role managers
create policy roles_select on core.roles for select to authenticated using (true);
create policy roles_insert on core.roles for insert to authenticated with check (core.has_permission('core.roles.manage'));
create policy roles_update on core.roles for update to authenticated
  using (core.has_permission('core.roles.manage')) with check (core.has_permission('core.roles.manage'));

create policy permissions_select on core.permissions for select to authenticated using (true);   -- keys change only through migrations

create policy role_permissions_select on core.role_permissions for select to authenticated using (true);
create policy role_permissions_insert on core.role_permissions for insert to authenticated with check (core.has_permission('core.roles.manage'));
create policy role_permissions_update on core.role_permissions for update to authenticated
  using (core.has_permission('core.roles.manage')) with check (core.has_permission('core.roles.manage'));

-- user_permissions (per-user grants)
create policy user_permissions_select on core.user_permissions for select to authenticated
  using (staff_id = core.current_staff_id() or core.has_permission('core.permissions.grant'));
create policy user_permissions_insert on core.user_permissions for insert to authenticated
  with check (core.has_permission('core.permissions.grant'));
create policy user_permissions_update on core.user_permissions for update to authenticated
  using (core.has_permission('core.permissions.grant')) with check (core.has_permission('core.permissions.grant'));

-- modules, branch_modules
create policy modules_select on core.modules for select to authenticated using (true);
create policy modules_insert on core.modules for insert to authenticated with check (core.has_permission('core.modules.manage'));
create policy modules_update on core.modules for update to authenticated
  using (core.has_permission('core.modules.manage')) with check (core.has_permission('core.modules.manage'));

create policy branch_modules_select on core.branch_modules for select to authenticated
  using (branch_id in (select core.user_branch_ids()));
create policy branch_modules_insert on core.branch_modules for insert to authenticated
  with check (core.has_permission('core.modules.manage', branch_id));
create policy branch_modules_update on core.branch_modules for update to authenticated
  using (core.has_permission('core.modules.manage', branch_id)) with check (core.has_permission('core.modules.manage', branch_id));

-- audit_log and events: read with core.audit.view in the row's branch; school-wide rows (no branch) IT Admin only. No direct writes.
create policy audit_log_select on core.audit_log for select to authenticated
  using ((branch_id is not null and core.has_permission('core.audit.view', branch_id))
         or (branch_id is null and core.is_it_admin()));
create policy events_select on core.events for select to authenticated
  using ((branch_id is not null and core.has_permission('core.audit.view', branch_id))
         or (branch_id is null and core.is_it_admin()));

-- notification channels and notifications
create policy notification_channels_select on core.notification_channels for select to authenticated using (true);
create policy notification_channels_insert on core.notification_channels for insert to authenticated with check (core.has_permission('core.settings.manage'));
create policy notification_channels_update on core.notification_channels for update to authenticated
  using (core.has_permission('core.settings.manage')) with check (core.has_permission('core.settings.manage'));

create policy notifications_select on core.notifications for select to authenticated
  using (staff_id = core.current_staff_id());
create policy notifications_update on core.notifications for update to authenticated
  using (staff_id = core.current_staff_id()) with check (staff_id = core.current_staff_id());

-- files: read-only through RLS; writes only through the register/confirm/delete functions
create policy files_select on core.files for select to authenticated
  using (core.can_read_file(bucket, branch_id, owner_id, upload_status));

-- settings: school-wide defaults readable by everyone signed in; branch overrides by branch members
create policy settings_select on core.settings for select to authenticated
  using (branch_id is null or branch_id in (select core.user_branch_ids()));
create policy settings_insert on core.settings for insert to authenticated
  with check (core.has_permission('core.settings.manage', branch_id));
create policy settings_update on core.settings for update to authenticated
  using (core.has_permission('core.settings.manage', branch_id)) with check (core.has_permission('core.settings.manage', branch_id));

-- System roles keep their identity: key and scope cannot change, and they cannot be deleted.
create function core.roles_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if old.is_system and (new.key <> old.key or new.scope <> old.scope or new.is_system <> old.is_system
                        or (new.deleted_at is not null and old.deleted_at is null)) then
    raise exception 'System roles cannot be renamed, re-scoped or deleted.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger roles_system_guard before update on core.roles for each row execute function core.roles_guard();

-- Live in-app notifications (the bell) ride on Realtime.
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table core.notifications;
  end if;
end $$;
