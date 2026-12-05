-- M0 / 0003: who is the caller, which branches do they belong to, what may they do.
-- All SECURITY DEFINER with a fixed (empty) search_path; everything is schema-qualified.

create function core.current_staff_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select s.id from core.staff s
  where s.user_id = auth.uid() and s.active and s.deleted_at is null
  limit 1
$$;

-- The caller's assignments that are active today (date taken in each branch's own timezone).
create function core.my_active_assignments()
returns table (branch_id uuid, role_id uuid, role_key text, scope text)
language sql stable security definer set search_path = '' as $$
  select a.branch_id, a.role_id, r.key, r.scope
  from core.staff_branch_assignments a
  join core.roles r on r.id = a.role_id and r.deleted_at is null
  join core.branches b on b.id = a.branch_id and b.deleted_at is null
  where a.staff_id = core.current_staff_id()
    and a.deleted_at is null
    and a.active_from <= (now() at time zone b.timezone)::date
    and (a.active_to is null or a.active_to >= (now() at time zone b.timezone)::date)
$$;

create function core.is_it_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from core.my_active_assignments() where role_key = 'super_admin')
$$;

create function core.is_chairman() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from core.my_active_assignments() where role_key = 'chairman')
$$;

-- Roles with scope 'global' (IT Admin, Chairman) see every branch.
create function core.is_global() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from core.my_active_assignments() where scope = 'global')
$$;

create function core.user_branch_ids() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select b.id from core.branches b where b.deleted_at is null and core.is_global()
  union
  select a.branch_id from core.my_active_assignments() a
$$;

-- has_permission(key, branch): IT Admin always. Otherwise a role grant (in that branch, or any branch for
-- global roles) or an unexpired per-user grant. With branch = null it means "in at least one branch".
create function core.has_permission(p_key text, p_branch_id uuid default null) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v_staff uuid := core.current_staff_id();
begin
  if v_staff is null then return false; end if;
  if core.is_it_admin() then return true; end if;

  if exists (
    select 1
    from core.my_active_assignments() a
    join core.role_permissions rp on rp.role_id = a.role_id and rp.deleted_at is null
    join core.permissions p on p.id = rp.permission_id and p.deleted_at is null and p.key = p_key
    where p_branch_id is null or a.scope = 'global' or a.branch_id = p_branch_id
  ) then return true; end if;

  return exists (
    select 1
    from core.user_permissions up
    join core.permissions p on p.id = up.permission_id and p.deleted_at is null and p.key = p_key
    where up.staff_id = v_staff
      and up.deleted_at is null
      and (up.expires_at is null or up.expires_at > now())
      and (
        p_branch_id is null
        or up.branch_id = p_branch_id
        or (up.branch_id is null and p_branch_id in (select core.user_branch_ids()))
      )
  );
end $$;

-- Can the caller see this person's staff row? (self is handled separately by the policy.)
create function core.can_view_staff(p_staff_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select core.is_it_admin()
    or exists (
      select 1 from core.staff_branch_assignments a
      where a.staff_id = p_staff_id and a.deleted_at is null
        and core.has_permission('core.staff.view', a.branch_id)
    )
$$;

create function core.assert_it_admin() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not core.is_it_admin() then
    raise exception 'Only IT Admin can do this.' using errcode = '42501';
  end if;
end $$;

-- (branch, permission key) pairs the caller effectively holds. Used by the UI to hide what is not allowed;
-- the database still enforces everything.
create function core.my_permission_pairs() returns table (branch_id uuid, key text)
language sql stable security definer set search_path = '' as $$
  with my_branches as (select core.user_branch_ids() as id)
  select b.id, p.key from my_branches b cross join core.permissions p
   where core.is_it_admin() and p.deleted_at is null
  union
  select b.id, p.key
  from core.my_active_assignments() a
  join core.role_permissions rp on rp.role_id = a.role_id and rp.deleted_at is null
  join core.permissions p on p.id = rp.permission_id and p.deleted_at is null
  join my_branches b on (a.scope = 'global' or b.id = a.branch_id)
  union
  select b.id, p.key
  from core.user_permissions up
  join core.permissions p on p.id = up.permission_id and p.deleted_at is null
  join my_branches b on (up.branch_id is null or up.branch_id = b.id)
  where up.staff_id = core.current_staff_id() and up.deleted_at is null
    and (up.expires_at is null or up.expires_at > now())
$$;

create function core.my_access() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_staff core.staff;
begin
  select * into v_staff from core.staff where id = core.current_staff_id();
  if v_staff.id is null then return null; end if;
  return jsonb_build_object(
    'staff', jsonb_build_object('id', v_staff.id, 'full_name', v_staff.full_name, 'email', v_staff.email,
                                'must_change_password', v_staff.must_change_password),
    'is_it_admin', core.is_it_admin(),
    'is_chairman', core.is_chairman(),
    'is_global', core.is_global(),
    'roles', coalesce((
      select jsonb_agg(jsonb_build_object('branch_id', a.branch_id, 'role_key', a.role_key, 'display_name', r.display_name))
      from core.my_active_assignments() a join core.roles r on r.id = a.role_id), '[]'::jsonb),
    'branches', coalesce((
      select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'code', b.code, 'timezone', b.timezone) order by b.name)
      from core.branches b where b.deleted_at is null and b.id in (select core.user_branch_ids())), '[]'::jsonb),
    'permissions', coalesce((
      select jsonb_object_agg(branch_id, keys)
      from (select branch_id, jsonb_agg(distinct key order by key) as keys from core.my_permission_pairs() group by branch_id) x), '{}'::jsonb)
  );
end $$;

-- First sign-in: the person chooses their own password, then this clears the flag.
create function core.complete_password_change() returns void
language sql security definer set search_path = '' as $$
  update core.staff set must_change_password = false where id = core.current_staff_id()
$$;

-- Called (as the signed-in IT Admin) by the admin-create-user Edge Function after the auth user exists.
create function core.admin_create_staff(
  p_user_id uuid, p_full_name text, p_email text, p_phone text, p_employee_code text, p_assignments jsonb
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_item jsonb; v_role uuid;
begin
  if not core.has_permission('core.staff.manage') then
    raise exception 'You are not allowed to create staff.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_assignments) is distinct from 'array' or jsonb_array_length(p_assignments) = 0 then
    raise exception 'At least one branch assignment is required.' using errcode = '22023';
  end if;

  insert into core.staff (user_id, full_name, email, phone, employee_code, must_change_password)
  values (p_user_id, btrim(p_full_name), btrim(p_email), nullif(btrim(p_phone), ''), nullif(btrim(p_employee_code), ''), true)
  returning id into v_id;

  for v_item in select * from jsonb_array_elements(p_assignments) loop
    select id into v_role from core.roles where key = v_item ->> 'role_key' and deleted_at is null;
    if v_role is null then
      raise exception 'Unknown role: %', v_item ->> 'role_key' using errcode = '22023';
    end if;
    insert into core.staff_branch_assignments (staff_id, branch_id, role_id, designation, active_from, active_to)
    values (v_id, (v_item ->> 'branch_id')::uuid, v_role, nullif(v_item ->> 'designation', ''),
            coalesce(nullif(v_item ->> 'active_from', '')::date, current_date), nullif(v_item ->> 'active_to', '')::date);
  end loop;
  return v_id;
end $$;

-- First IT Admin, created by scripts/seed-admin.ts with the service role. Safe to run again.
create function core.bootstrap_it_admin(p_user_id uuid, p_email text, p_full_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_role uuid; v_branch record;
begin
  select id into v_role from core.roles where key = 'super_admin' and deleted_at is null;
  insert into core.staff (user_id, full_name, email, must_change_password)
  values (p_user_id, btrim(p_full_name), btrim(p_email), true)
  on conflict (user_id) do update set active = true, deleted_at = null
  returning id into v_id;
  for v_branch in select id from core.branches where deleted_at is null loop
    insert into core.staff_branch_assignments (staff_id, branch_id, role_id, designation)
    select v_id, v_branch.id, v_role, 'IT Admin'
    where not exists (select 1 from core.staff_branch_assignments a
                      where a.staff_id = v_id and a.branch_id = v_branch.id and a.role_id = v_role and a.deleted_at is null);
  end loop;
  return v_id;
end $$;
revoke execute on function core.bootstrap_it_admin(uuid, text, text) from authenticated;

-- Keep who-granted-what honest: the granter is always the signed-in person.
create function core.user_permissions_set_granter() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then new.granted_by := coalesce(core.current_staff_id(), new.granted_by);
  else new.granted_by := old.granted_by; end if;
  return new;
end $$;
create trigger user_permissions_granter before insert or update on core.user_permissions
  for each row execute function core.user_permissions_set_granter();

-- A staff row can never be re-pointed at a different login.
create function core.staff_lock_user_id() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.user_id <> old.user_id then raise exception 'user_id cannot be changed.' using errcode = '42501'; end if;
  return new;
end $$;
create trigger staff_user_id_locked before update on core.staff for each row execute function core.staff_lock_user_id();

-- Every new branch gets a branch_modules row per module, and vice versa.
create function core.seed_branch_modules() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'branches' then
    insert into core.branch_modules (branch_id, module_id, enabled)
    select new.id, m.id, m.default_enabled from core.modules m where m.deleted_at is null
    on conflict do nothing;
  else
    insert into core.branch_modules (branch_id, module_id, enabled)
    select b.id, new.id, new.default_enabled from core.branches b where b.deleted_at is null
    on conflict do nothing;
  end if;
  return new;
end $$;
create trigger branches_seed_modules after insert on core.branches for each row execute function core.seed_branch_modules();
create trigger modules_seed_branches after insert on core.modules for each row execute function core.seed_branch_modules();
