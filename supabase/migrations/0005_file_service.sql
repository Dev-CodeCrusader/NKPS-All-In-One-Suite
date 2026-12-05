-- M0 / 0005: file records, authorisation for the Cloudflare Worker, quota tracking.
-- File CONTENTS live in R2; the database only holds records (CLAUDE.md, PLAN 3.4).

-- Read rule for a file row (used by the files SELECT policy).
create function core.can_read_file(p_bucket text, p_branch_id uuid, p_owner uuid, p_status text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when p_owner = core.current_staff_id() and (p_status = 'pending' or p_bucket = 'nkps-private') then true
    when p_status <> 'ready' then false
    when p_bucket = 'nkps-sensitive' then core.has_permission('students.sensitive.view', p_branch_id)
    else p_branch_id in (select core.user_branch_ids()) and core.has_permission('core.files.read', p_branch_id)
  end
$$;

create function core.can_upload_file(p_bucket text, p_branch_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_branch_id in (select core.user_branch_ids())
     and core.has_permission(case when p_bucket = 'nkps-sensitive' then 'students.sensitive.view' else 'core.files.upload' end, p_branch_id)
$$;

-- Step 1 of an upload: validate, de-duplicate, create the (pending) record.
create function core.register_file(
  p_bucket text, p_branch_id uuid, p_kind text, p_mime text, p_name text,
  p_size_bytes bigint, p_original_size_bytes bigint, p_sha256 text,
  p_module text default null, p_retention_rule text default null, p_thumb_of uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_staff uuid := core.current_staff_id();
  v_max bigint; v_allowed jsonb; v_dup uuid; v_id uuid := gen_random_uuid(); v_ext text; v_key text;
begin
  if v_staff is null then raise exception 'Not signed in.' using errcode = '42501'; end if;
  if p_bucket not in ('nkps-private', 'nkps-sensitive') then
    raise exception 'Unknown storage bucket.' using errcode = '22023';
  end if;
  if not core.can_upload_file(p_bucket, p_branch_id) then
    raise exception 'You are not allowed to upload files here.' using errcode = '42501';
  end if;
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid file checksum.' using errcode = '22023';
  end if;

  v_max := coalesce((core.get_setting('files.max_size_bytes', p_branch_id) #>> '{}')::bigint, 5242880);
  if p_size_bytes is null or p_size_bytes < 1 then raise exception 'The file is empty.' using errcode = '22023'; end if;
  if p_size_bytes > v_max then
    raise exception 'The file is too large. The limit is % MB.', round(v_max / 1048576.0, 1) using errcode = '54000';
  end if;
  v_allowed := core.get_setting('files.allowed_mimes', p_branch_id);
  if v_allowed is not null and jsonb_typeof(v_allowed) = 'array' and not (v_allowed ? p_mime) then
    raise exception 'This type of file is not allowed.' using errcode = '22023';
  end if;

  -- Never store the same bytes twice in the same bucket and branch.
  select f.id into v_dup from core.files f
   where f.bucket = p_bucket and f.branch_id = p_branch_id and f.sha256 = p_sha256
     and f.upload_status = 'ready' and f.deleted_at is null
   limit 1;
  if v_dup is not null then
    if p_thumb_of is not null then
      update core.files set thumb_file_id = v_dup where id = p_thumb_of and owner_id = v_staff;
    end if;
    return jsonb_build_object('file_id', v_dup, 'duplicate', true, 'bucket', p_bucket);
  end if;

  v_ext := case p_mime
    when 'image/webp' then '.webp' when 'image/jpeg' then '.jpg' when 'image/png' then '.png'
    when 'application/pdf' then '.pdf' else '' end;
  v_key := p_branch_id::text || '/' || p_kind || '/' || v_id::text || v_ext;

  insert into core.files (id, r2_key, bucket, kind, name, mime, size_bytes, original_size_bytes, sha256,
                          owner_id, branch_id, module, retention_rule)
  values (v_id, v_key, p_bucket, p_kind, p_name, p_mime, p_size_bytes, p_original_size_bytes, p_sha256,
          v_staff, p_branch_id, p_module, p_retention_rule);

  if p_thumb_of is not null then
    update core.files set thumb_file_id = v_id where id = p_thumb_of and owner_id = v_staff;
  end if;
  return jsonb_build_object('file_id', v_id, 'duplicate', false, 'bucket', p_bucket);
end $$;

-- Step 3: after the Worker has checked the real object size in R2.
create function core.confirm_file_upload(p_file_id uuid, p_actual_size bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare v_f core.files;
begin
  select * into v_f from core.files where id = p_file_id and deleted_at is null;
  if v_f.id is null or v_f.owner_id is distinct from core.current_staff_id() then
    raise exception 'File not found.' using errcode = '42501';
  end if;
  if v_f.upload_status = 'ready' then return; end if;
  if p_actual_size is distinct from v_f.size_bytes then
    raise exception 'The uploaded file does not match what was expected.' using errcode = '22023';
  end if;
  update core.files set upload_status = 'ready' where id = p_file_id;
end $$;

-- Called by the Worker with the USER's JWT, so RLS and permissions decide. Never reveals why on denial.
create function core.authorize_file(p_file_id uuid, p_action text) returns jsonb
language plpgsql set search_path = '' as $$
declare v_f core.files; v_ttl integer;
begin
  if p_action not in ('upload', 'download') then
    return jsonb_build_object('allowed', false, 'reason', 'bad_action');
  end if;
  select * into v_f from core.files where id = p_file_id and deleted_at is null;   -- RLS applies here
  if v_f.id is null then return jsonb_build_object('allowed', false, 'reason', 'denied'); end if;

  if p_action = 'upload' then
    if v_f.upload_status <> 'pending' or v_f.owner_id is distinct from core.current_staff_id()
       or not core.can_upload_file(v_f.bucket, v_f.branch_id) then
      return jsonb_build_object('allowed', false, 'reason', 'denied');
    end if;
  else
    if v_f.upload_status <> 'ready' then return jsonb_build_object('allowed', false, 'reason', 'denied'); end if;
    if v_f.bucket = 'nkps-sensitive' then
      perform core.log_view('core.files', v_f.id, 'File download');
    end if;
  end if;

  v_ttl := greatest(60, least(120, coalesce((core.get_setting('files.signed_url_seconds', v_f.branch_id) #>> '{}')::integer, 90)));
  return jsonb_build_object('allowed', true, 'bucket', v_f.bucket, 'r2_key', v_f.r2_key,
                            'storage_tier', v_f.storage_tier, 'mime', v_f.mime, 'size_bytes', v_f.size_bytes,
                            'ttl_seconds', v_ttl);
end $$;

create function core.soft_delete_file(p_file_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_f core.files;
begin
  select * into v_f from core.files where id = p_file_id and deleted_at is null;
  if v_f.id is null or not (v_f.owner_id = core.current_staff_id() or core.has_permission('core.files.manage', v_f.branch_id)) then
    raise exception 'File not found.' using errcode = '42501';
  end if;
  update core.files set deleted_at = now() where id = p_file_id;   -- R2 object is purged by the retention job after 30 days
end $$;

-- Usage by branch, module and file type (RLS applies: callers only see files they may see).
create view core.storage_usage with (security_invoker = true) as
  select branch_id, coalesce(module, 'unassigned') as module, kind, storage_tier,
         count(*)::bigint as file_count, coalesce(sum(size_bytes), 0)::bigint as bytes
  from core.files
  where deleted_at is null and upload_status = 'ready'
  group by branch_id, coalesce(module, 'unassigned'), kind, storage_tier;

-- Whole-school quota figure for the dashboard card. R2's free allowance is per account, not per branch.
create function core.storage_summary() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_used bigint; v_limit bigint; v_pct numeric; v_alerts jsonb; v_warn int; v_crit int; v_level text;
begin
  if not core.has_permission('core.storage.view') then
    raise exception 'You are not allowed to view storage usage.' using errcode = '42501';
  end if;
  -- Deleted files still occupy R2 for 30 days (recoverable), so they still count.
  select coalesce(sum(size_bytes), 0) into v_used from core.files
   where upload_status = 'ready' and storage_tier = 'hot'
     and (deleted_at is null or deleted_at > now() - interval '30 days');
  v_limit := coalesce((core.get_setting('storage.hot_limit_bytes') #>> '{}')::bigint, 10737418240);
  v_alerts := coalesce(core.get_setting('storage.alert_pcts'), '[70,85]'::jsonb);
  v_warn := (v_alerts ->> 0)::int; v_crit := (v_alerts ->> 1)::int;
  v_pct := round(v_used * 100.0 / nullif(v_limit, 0), 2);
  v_level := case when v_pct >= v_crit then 'critical' when v_pct >= v_warn then 'warning' else 'ok' end;
  return jsonb_build_object('used_bytes', v_used, 'limit_bytes', v_limit, 'pct', coalesce(v_pct, 0),
                            'level', v_level, 'warn_pct', v_warn, 'critical_pct', v_crit);
end $$;

-- Keep-alive: a harmless public call so the free Supabase project never pauses (daily GitHub Action).
create function public.keep_alive() returns timestamptz
language sql stable as $$ select now() $$;
grant execute on function public.keep_alive() to anon, authenticated;
