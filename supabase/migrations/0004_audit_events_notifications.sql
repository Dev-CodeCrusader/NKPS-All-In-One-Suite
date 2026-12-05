-- M0 / 0004: audit trail, event outbox, notification service, settings reader.

create function core.get_setting(p_key text, p_branch_id uuid default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select s.value from core.settings s where s.key = p_key and s.branch_id = p_branch_id and s.deleted_at is null),
    (select s.value from core.settings s where s.key = p_key and s.branch_id is null and s.deleted_at is null)
  )
$$;

-- Generic audit trigger: who, when, branch, table, row, old and new values.
create function core.audit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_old jsonb; v_new jsonb; v_action text; v_src jsonb;
begin
  if tg_op = 'INSERT' then
    v_new := to_jsonb(new); v_action := 'insert'; v_src := v_new;
  elsif tg_op = 'UPDATE' then
    v_old := to_jsonb(old); v_new := to_jsonb(new); v_src := v_new;
    if v_old = v_new then return null; end if;
    v_action := case
      when old.deleted_at is null and new.deleted_at is not null then 'soft_delete'
      when old.deleted_at is not null and new.deleted_at is null then 'restore'
      else 'update' end;
  else
    v_old := to_jsonb(old); v_action := 'delete'; v_src := v_old;
  end if;

  insert into core.audit_log (actor_staff_id, actor_user_id, branch_id, table_schema, table_name, row_id, action, old_values, new_values)
  values (core.current_staff_id(), auth.uid(),
          nullif(v_src ->> 'branch_id', '')::uuid, tg_table_schema, tg_table_name,
          (v_src ->> 'id')::uuid, v_action, v_old, v_new);
  return null;
end $$;

do $$
declare t text;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'core' and c.relkind = 'r'
             and c.relname not in ('audit_log', 'events', 'notifications') loop
    execute format('create trigger %I after insert or update or delete on core.%I for each row execute function core.audit()', t || '_audit', t);
  end loop;
end $$;

-- Sensitive views: the module calls this whenever it shows protected data. A reason is mandatory.
create function core.log_view(p_entity text, p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_schema text; v_table text;
begin
  if core.current_staff_id() is null then
    raise exception 'Not signed in.' using errcode = '42501';
  end if;
  if p_reason is null or length(btrim(p_reason)) = 0 then
    raise exception 'A reason is required to view this.' using errcode = '22023';
  end if;
  if position('.' in p_entity) > 0 then
    v_schema := split_part(p_entity, '.', 1); v_table := substr(p_entity, position('.' in p_entity) + 1);
  else
    v_schema := 'core'; v_table := p_entity;
  end if;
  insert into core.audit_log (actor_staff_id, actor_user_id, table_schema, table_name, row_id, action, reason)
  values (core.current_staff_id(), auth.uid(), v_schema, v_table, p_id, 'view', btrim(p_reason));
end $$;

-- Event outbox. Callers must belong to the branch (or be IT Admin for school-wide events).
create function core.emit_event(p_type text, p_branch_id uuid, p_payload jsonb default '{}'::jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if core.current_staff_id() is null then
    raise exception 'Not signed in.' using errcode = '42501';
  end if;
  if p_branch_id is null then
    if not core.is_it_admin() then
      raise exception 'Only IT Admin can emit school-wide events.' using errcode = '42501';
    end if;
  elsif p_branch_id not in (select core.user_branch_ids()) then
    raise exception 'You do not belong to this branch.' using errcode = '42501';
  end if;
  insert into core.events (type, branch_id, actor_staff_id, payload)
  values (p_type, p_branch_id, core.current_staff_id(), coalesce(p_payload, '{}'::jsonb))
  returning id into v_id;
  return v_id;
end $$;

-- Shared notification service. Only server-side code calls this (not exposed to clients).
create function core.notify(p_staff_id uuid, p_title text, p_body text default null, p_link text default null,
                            p_branch_id uuid default null, p_event_id uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_ch record;
begin
  insert into core.notifications (staff_id, branch_id, event_id, channel, title, body, link, delivery_status)
  values (p_staff_id, p_branch_id, p_event_id, 'in_app', p_title, p_body, p_link, 'delivered')
  returning id into v_id;
  -- Other channels are queued for the services that will deliver them (push, WhatsApp, email).
  for v_ch in select key from core.notification_channels where enabled and key <> 'in_app' and deleted_at is null loop
    insert into core.notifications (staff_id, branch_id, event_id, channel, title, body, link, delivery_status)
    values (p_staff_id, p_branch_id, p_event_id, v_ch.key, p_title, p_body, p_link, 'pending');
  end loop;
  return v_id;
end $$;
revoke execute on function core.notify(uuid, text, text, text, uuid, uuid) from authenticated;

-- Proof that real-time delivery works: IT Admin sends a test event to themselves.
create function core.send_test_notification() returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_event uuid; v_id uuid;
begin
  perform core.assert_it_admin();
  v_event := core.emit_event('test.notification', null, jsonb_build_object('sent_at', now()));
  v_id := core.notify(core.current_staff_id(), 'Test notification',
                      'If you can see this in the bell straight away, live delivery is working.', '/', null, v_event);
  return v_id;
end $$;
