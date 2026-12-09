-- M1 / 0008: Local Agent. Registration (pairing code), heartbeat, and a generic job queue.
-- Print, PDF rendering and WhatsApp (later milestones) only add job handlers; they need no changes here.
--
-- How an agent is identified: each agent has its own Supabase Auth login (created by the `agent-register`
-- Edge Function), so its requests carry a normal user id. `core.current_agent_id()` maps that id to an ACTIVE
-- agent row, so revoking an agent here takes effect on the very next request, even before its token expires.
-- Agents have no `core.staff` row, so every staff-based policy in M0 already gives them nothing.

insert into core.permissions (key, module, description, is_sensitive) values
  ('core.agents.view',   'core', 'See Local Agents, their status and recent jobs', false),
  ('core.agents.manage', 'core', 'Add, pair and revoke Local Agents; send test jobs', false)
on conflict do nothing;

insert into core.settings (key, value, value_type, group_name, description) values
  ('agent.heartbeat_seconds',     '60'::jsonb,  'number', 'agent', 'How often each Local Agent reports that it is alive, in seconds.'),
  ('agent.offline_after_seconds', '150'::jsonb, 'number', 'agent', 'An agent is shown as Offline when it has not reported for this many seconds.'),
  ('agent.poll_seconds',          '30'::jsonb,  'number', 'agent', 'How often an agent checks for jobs when live updates are not available, in seconds.'),
  ('agent.pairing_code_minutes',  '15'::jsonb,  'number', 'agent', 'How long a pairing code works, in minutes.'),
  ('agent.job_timeout_seconds',   '60'::jsonb,  'number', 'agent', 'Default time an agent may spend on one job before it is retried or failed.'),
  ('agent.job_max_attempts',      '3'::jsonb,   'number', 'agent', 'Default number of tries for a job before it is marked failed.'),
  ('agent.update_check_hours',    '24'::jsonb,  'number', 'agent', 'How often an agent looks for a new signed release, in hours.')
on conflict do nothing;

-- ---------------------------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------------------------
create table core.agents (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references core.branches (id),
  name text not null check (length(btrim(name)) between 1 and 80),
  status text not null default 'pending' check (status in ('pending', 'active', 'revoked')),
  auth_user_id uuid unique references auth.users (id),   -- the agent's own login; set when pairing completes
  paired_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz
);
create unique index agents_name_uq on core.agents (branch_id, lower(name)) where deleted_at is null;
create index agents_branch_ix on core.agents (branch_id);

-- Latest heartbeat per agent. Kept apart from `agents` so a report every minute never floods the audit log.
create table core.agent_status (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null unique references core.agents (id),
  branch_id uuid not null references core.branches (id),
  hostname text,
  version text,
  capabilities jsonb not null default '[]'::jsonb,
  free_disk_bytes bigint,
  last_heartbeat_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz
);

-- Pairing codes are stored as a SHA-256 hash only. The code itself is shown once, in the portal.
create table core.agent_pairing_codes (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references core.agents (id),
  branch_id uuid not null references core.branches (id),
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz
);
create unique index agent_pairing_hash_uq on core.agent_pairing_codes (code_hash) where used_at is null and deleted_at is null;
create index agent_pairing_agent_ix on core.agent_pairing_codes (agent_id);

create table core.agent_jobs (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references core.branches (id),
  type text not null check (type ~ '^[a-z][a-z0-9_.]{1,60}$'),
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued', 'claimed', 'running', 'done', 'failed', 'cancelled')),
  target_agent_id uuid references core.agents (id),     -- null = any agent of the branch
  agent_id uuid references core.agents (id),            -- the agent that claimed it
  attempts integer not null default 0,
  max_attempts integer not null default 3 check (max_attempts between 1 and 10),
  timeout_seconds integer not null default 60 check (timeout_seconds between 5 and 3600),
  run_after timestamptz not null default now(),
  cancel_requested boolean not null default false,
  result jsonb,
  error text,
  source_module text,
  source_id uuid,
  requested_by uuid,
  claimed_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid,
  deleted_at timestamptz
);
create index agent_jobs_queue_ix on core.agent_jobs (branch_id, run_after) where status = 'queued' and deleted_at is null;
create index agent_jobs_agent_ix on core.agent_jobs (agent_id, created_at desc);
create index agent_jobs_branch_ix on core.agent_jobs (branch_id, created_at desc);

do $$
declare t text;
begin
  foreach t in array array['agents', 'agent_status', 'agent_pairing_codes', 'agent_jobs'] loop
    execute format('create trigger %I before insert or update on core.%I for each row execute function core.set_row_defaults()', t || '_defaults', t);
    execute format('create trigger %I before delete on core.%I for each row execute function core.block_hard_delete()', t || '_nodelete', t);
    execute format('alter table core.%I enable row level security', t);
  end loop;
  -- Audit: who added or revoked an agent, and every job. Not heartbeats, and not pairing-code rows.
  create trigger agents_audit after insert or update or delete on core.agents for each row execute function core.audit();
  create trigger agent_jobs_audit after insert or update or delete on core.agent_jobs for each row execute function core.audit();
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Who is the caller?
-- ---------------------------------------------------------------------------------------------------------------
create function core.current_agent_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select a.id from core.agents a
  where a.auth_user_id = auth.uid() and a.status = 'active' and a.deleted_at is null
  limit 1
$$;

create function core.current_agent_branch_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select a.branch_id from core.agents a
  where a.auth_user_id = auth.uid() and a.status = 'active' and a.deleted_at is null
  limit 1
$$;

-- Raises unless the caller is an active agent. Locks nothing; returns the agent row.
create function core.assert_agent() returns core.agents
language plpgsql stable security definer set search_path = '' as $$
declare v core.agents;
begin
  select * into v from core.agents a
   where a.auth_user_id = auth.uid() and a.status = 'active' and a.deleted_at is null;
  if v.id is null then
    raise exception 'This agent is not registered or was revoked.' using errcode = '42501';
  end if;
  return v;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Pairing
-- ---------------------------------------------------------------------------------------------------------------
-- 10 characters from a 32-letter alphabet without 0/O/1/I (about 50 bits), shown as XXXXX-XXXXX.
-- gen_random_uuid() is cryptographically random; bytes 6 and 8 carry fixed bits, so they are skipped.
-- 256 is a multiple of 32, so taking a byte modulo 32 adds no bias.
create function core.gen_pairing_code() returns text
language plpgsql volatile set search_path = '' as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bytes bytea := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
  v_idx int[] := array[0, 1, 2, 3, 4, 5, 9, 10, 11, 12];
  v_out text := '';
  i int;
begin
  for i in 1 .. 10 loop
    v_out := v_out || substr(v_alphabet, (get_byte(v_bytes, v_idx[i]) % 32) + 1, 1);
    if i = 5 then v_out := v_out || '-'; end if;
  end loop;
  return v_out;
end $$;
revoke execute on function core.gen_pairing_code() from authenticated;

create function core.hash_pairing_code(p_code text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(regexp_replace(upper(coalesce(p_code, '')), '[^A-Z0-9]', '', 'g'), 'UTF8')), 'hex')
$$;
revoke execute on function core.hash_pairing_code(text) from authenticated;

-- Replaces any unused code for the agent with a fresh one. Internal.
create function core.issue_pairing_code(p_agent_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_agent core.agents; v_code text; v_minutes int; v_expires timestamptz;
begin
  select * into v_agent from core.agents where id = p_agent_id and deleted_at is null;
  if v_agent.id is null then raise exception 'Agent not found.' using errcode = '22023'; end if;
  v_minutes := greatest(1, least(60, coalesce((core.get_setting('agent.pairing_code_minutes', v_agent.branch_id) #>> '{}')::int, 15)));
  v_expires := now() + make_interval(mins => v_minutes);
  update core.agent_pairing_codes set deleted_at = now()
   where agent_id = p_agent_id and used_at is null and deleted_at is null;
  v_code := core.gen_pairing_code();
  insert into core.agent_pairing_codes (agent_id, branch_id, code_hash, expires_at)
  values (p_agent_id, v_agent.branch_id, core.hash_pairing_code(v_code), v_expires);
  return jsonb_build_object('agent_id', p_agent_id, 'pairing_code', v_code, 'expires_at', v_expires);
end $$;
revoke execute on function core.issue_pairing_code(uuid) from authenticated;

-- IT Admin: add an agent for a branch. The returned pairing code is shown once and never stored in clear.
create function core.create_agent(p_branch_id uuid, p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not core.has_permission('core.agents.manage', p_branch_id) then
    raise exception 'You are not allowed to add agents.' using errcode = '42501';
  end if;
  if not exists (select 1 from core.branches where id = p_branch_id and deleted_at is null) then
    raise exception 'Choose a branch.' using errcode = '22023';
  end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 80 then
    raise exception 'Enter a name for the agent (up to 80 characters).' using errcode = '22023';
  end if;
  if exists (select 1 from core.agents where branch_id = p_branch_id and lower(name) = lower(btrim(p_name)) and deleted_at is null) then
    raise exception 'This branch already has an agent with that name.' using errcode = '23505';
  end if;
  insert into core.agents (branch_id, name) values (p_branch_id, btrim(p_name)) returning id into v_id;
  return core.issue_pairing_code(v_id);
end $$;

-- A new code for an agent that has not paired yet (the first one expired or was lost).
create function core.new_pairing_code(p_agent_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_agent core.agents;
begin
  select * into v_agent from core.agents where id = p_agent_id and deleted_at is null;
  if v_agent.id is null or not core.has_permission('core.agents.manage', v_agent.branch_id) then
    raise exception 'You are not allowed to do this.' using errcode = '42501';
  end if;
  if v_agent.status <> 'pending' then
    raise exception 'This agent is already paired. Add a new agent instead.' using errcode = '22023';
  end if;
  return core.issue_pairing_code(p_agent_id);
end $$;

-- Edge Function agent-register (service role): exchange a code. Single use. Same answer for wrong, used or expired.
create function core.agent_redeem_pairing(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_row core.agent_pairing_codes; v_agent core.agents;
begin
  update core.agent_pairing_codes c set used_at = now()
   where c.code_hash = core.hash_pairing_code(p_code)
     and c.used_at is null and c.deleted_at is null and c.expires_at > now()
     and exists (select 1 from core.agents a where a.id = c.agent_id and a.status = 'pending' and a.deleted_at is null)
  returning c.* into v_row;
  if v_row.id is null then return null; end if;
  select * into v_agent from core.agents where id = v_row.agent_id;
  return jsonb_build_object('agent_id', v_agent.id, 'branch_id', v_agent.branch_id, 'name', v_agent.name);
end $$;
revoke execute on function core.agent_redeem_pairing(text) from authenticated;

-- Edge Function agent-register (service role): the agent's login exists, so activate the agent.
create function core.agent_complete_registration(
  p_agent_id uuid, p_auth_user_id uuid, p_hostname text, p_version text, p_capabilities jsonb
) returns void
language plpgsql security definer set search_path = '' as $$
declare v_agent core.agents;
begin
  update core.agents set auth_user_id = p_auth_user_id, status = 'active', paired_at = now()
   where id = p_agent_id and status = 'pending' and deleted_at is null
  returning * into v_agent;
  if v_agent.id is null then raise exception 'This agent can no longer be paired.' using errcode = '22023'; end if;
  insert into core.agent_status (agent_id, branch_id, hostname, version, capabilities, last_heartbeat_at)
  values (p_agent_id, v_agent.branch_id, left(p_hostname, 120), left(p_version, 40),
          case when jsonb_typeof(p_capabilities) = 'array' then p_capabilities else '[]'::jsonb end, now())
  on conflict (agent_id) do update
    set hostname = excluded.hostname, version = excluded.version, capabilities = excluded.capabilities,
        last_heartbeat_at = excluded.last_heartbeat_at;
end $$;
revoke execute on function core.agent_complete_registration(uuid, uuid, text, text, jsonb) from authenticated;

-- Edge Function agent-auth (service role): is this agent allowed to sign in right now?
create function core.agent_lookup(p_agent_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('agent_id', a.id, 'branch_id', a.branch_id, 'status', a.status, 'auth_user_id', a.auth_user_id)
  from core.agents a where a.id = p_agent_id and a.deleted_at is null
$$;
revoke execute on function core.agent_lookup(uuid) from authenticated;

-- IT Admin: revoke. Immediate: the agent's next request is refused. Its queued and running work is released.
create function core.revoke_agent(p_agent_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_agent core.agents;
begin
  select * into v_agent from core.agents where id = p_agent_id and deleted_at is null;
  if v_agent.id is null or not core.has_permission('core.agents.manage', v_agent.branch_id) then
    raise exception 'You are not allowed to do this.' using errcode = '42501';
  end if;
  if v_agent.status = 'revoked' then return; end if;
  update core.agents set status = 'revoked', revoked_at = now(), revoked_by = core.current_staff_id() where id = p_agent_id;
  update core.agent_pairing_codes set deleted_at = now() where agent_id = p_agent_id and used_at is null and deleted_at is null;
  -- Work meant only for this agent is cancelled; work any agent of the branch could do goes back to the queue.
  update core.agent_jobs set status = 'cancelled', finished_at = now(), error = 'The agent was revoked.'
   where target_agent_id = p_agent_id and status in ('queued', 'claimed', 'running') and deleted_at is null;
  update core.agent_jobs set status = 'queued', agent_id = null, claimed_at = null, started_at = null
   where agent_id = p_agent_id and status in ('claimed', 'running') and deleted_at is null;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Agent-side calls (the caller must be an active agent)
-- ---------------------------------------------------------------------------------------------------------------
-- Jobs that ran past their time limit go back to the queue (with a delay) or fail for good. Internal.
create function core.reap_agent_jobs(p_branch_id uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  update core.agent_jobs j set
    status = case when j.attempts >= j.max_attempts or j.cancel_requested then 'failed' else 'queued' end,
    error = 'The job took too long and was stopped.',
    agent_id = case when j.attempts >= j.max_attempts or j.cancel_requested then j.agent_id else null end,
    run_after = case when j.attempts >= j.max_attempts or j.cancel_requested then j.run_after
                     else now() + make_interval(secs => least(300, 30 * power(2, greatest(j.attempts - 1, 0)))) end,
    finished_at = case when j.attempts >= j.max_attempts or j.cancel_requested then now() else null end
  where j.branch_id = p_branch_id and j.status in ('claimed', 'running') and j.deleted_at is null
    and j.claimed_at + make_interval(secs => j.timeout_seconds) < now();
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke execute on function core.reap_agent_jobs(uuid) from authenticated;

create function core.agent_heartbeat(
  p_hostname text, p_version text, p_capabilities jsonb, p_free_disk_bytes bigint
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_agent core.agents;
begin
  v_agent := core.assert_agent();
  insert into core.agent_status (agent_id, branch_id, hostname, version, capabilities, free_disk_bytes, last_heartbeat_at)
  values (v_agent.id, v_agent.branch_id, left(p_hostname, 120), left(p_version, 40),
          case when jsonb_typeof(p_capabilities) = 'array' then p_capabilities else '[]'::jsonb end,
          greatest(p_free_disk_bytes, 0), now())
  on conflict (agent_id) do update
    set hostname = excluded.hostname, version = excluded.version, capabilities = excluded.capabilities,
        free_disk_bytes = excluded.free_disk_bytes, last_heartbeat_at = excluded.last_heartbeat_at;
  perform core.reap_agent_jobs(v_agent.branch_id);
  return jsonb_build_object('ok', true, 'server_time', now());
end $$;

-- Tunable values the agent needs. They live in settings (edited by IT Admin), never in the agent's code.
create function core.agent_config() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_agent core.agents;
begin
  v_agent := core.assert_agent();
  return jsonb_build_object(
    'agent_id', v_agent.id, 'branch_id', v_agent.branch_id, 'name', v_agent.name,
    'heartbeat_seconds', coalesce((core.get_setting('agent.heartbeat_seconds', v_agent.branch_id) #>> '{}')::int, 60),
    'poll_seconds', coalesce((core.get_setting('agent.poll_seconds', v_agent.branch_id) #>> '{}')::int, 30),
    'update_check_hours', coalesce((core.get_setting('agent.update_check_hours', v_agent.branch_id) #>> '{}')::int, 24));
end $$;

-- Atomic claim: FOR UPDATE SKIP LOCKED means two agents (or two calls) can never take the same job.
create function core.claim_agent_job(p_types text[] default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_agent core.agents; v_job core.agent_jobs;
begin
  v_agent := core.assert_agent();
  perform core.reap_agent_jobs(v_agent.branch_id);
  select * into v_job from core.agent_jobs j
   where j.branch_id = v_agent.branch_id and j.status = 'queued' and j.deleted_at is null
     and j.cancel_requested = false and j.run_after <= now()
     and (j.target_agent_id is null or j.target_agent_id = v_agent.id)
     and (p_types is null or j.type = any (p_types))
   order by (j.target_agent_id is null), j.run_after, j.created_at
   limit 1
   for update skip locked;
  if v_job.id is null then return null; end if;
  update core.agent_jobs set status = 'claimed', agent_id = v_agent.id, attempts = attempts + 1,
         claimed_at = now(), started_at = null, finished_at = null
   where id = v_job.id returning * into v_job;
  return to_jsonb(v_job);
end $$;

-- running | done | failed | cancelled. A failed job can ask for a retry; it waits 30 s, 60 s, 120 s ... (max 5 min).
create function core.report_agent_job(
  p_job_id uuid, p_outcome text, p_result jsonb default null, p_error text default null, p_retry boolean default false
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_agent core.agents; v_job core.agent_jobs; v_status text;
begin
  v_agent := core.assert_agent();
  if p_outcome not in ('running', 'done', 'failed', 'cancelled') then
    raise exception 'Unknown outcome.' using errcode = '22023';
  end if;
  if p_result is not null and octet_length(p_result::text) > 65536 then
    raise exception 'The result is too large.' using errcode = '54000';
  end if;
  select * into v_job from core.agent_jobs where id = p_job_id and deleted_at is null for update;
  if v_job.id is null or v_job.agent_id is distinct from v_agent.id then
    raise exception 'This job is not yours.' using errcode = '42501';
  end if;
  if v_job.status not in ('claimed', 'running') then
    return jsonb_build_object('status', v_job.status, 'ignored', true);   -- already finished (for example reaped)
  end if;
  if p_outcome = 'running' then
    update core.agent_jobs set status = 'running', started_at = coalesce(started_at, now()) where id = p_job_id
    returning status into v_status;
  elsif p_outcome = 'done' then
    update core.agent_jobs set status = 'done', result = p_result, error = null, finished_at = now() where id = p_job_id
    returning status into v_status;
  elsif p_outcome = 'cancelled' then
    update core.agent_jobs set status = 'cancelled', error = left(p_error, 2000), finished_at = now() where id = p_job_id
    returning status into v_status;
  elsif p_retry and v_job.attempts < v_job.max_attempts and not v_job.cancel_requested then
    update core.agent_jobs set status = 'queued', agent_id = null, claimed_at = null, started_at = null,
           error = left(p_error, 2000),
           run_after = now() + make_interval(secs => least(300, 30 * power(2, greatest(v_job.attempts - 1, 0))))
     where id = p_job_id returning status into v_status;
  else
    update core.agent_jobs set status = 'failed', error = left(p_error, 2000), result = p_result, finished_at = now()
     where id = p_job_id returning status into v_status;
  end if;
  return jsonb_build_object('status', v_status);
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Portal calls
-- ---------------------------------------------------------------------------------------------------------------
-- Other modules enqueue work through their own functions (for example the print-job service) that call this.
-- It is not callable from the browser.
create function core.enqueue_agent_job(
  p_branch_id uuid, p_type text, p_payload jsonb default '{}'::jsonb, p_target_agent_id uuid default null,
  p_timeout_seconds integer default null, p_max_attempts integer default null,
  p_source_module text default null, p_source_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if p_type is null or p_type !~ '^[a-z][a-z0-9_.]{1,60}$' then
    raise exception 'Invalid job type.' using errcode = '22023';
  end if;
  if p_payload is not null and octet_length(p_payload::text) > 65536 then
    raise exception 'The job details are too large.' using errcode = '54000';
  end if;
  if not exists (select 1 from core.branches where id = p_branch_id and deleted_at is null) then
    raise exception 'Choose a branch.' using errcode = '22023';
  end if;
  if p_target_agent_id is not null and not exists (
       select 1 from core.agents where id = p_target_agent_id and branch_id = p_branch_id and status = 'active' and deleted_at is null) then
    raise exception 'That agent is not active in this branch.' using errcode = '22023';
  end if;
  insert into core.agent_jobs (branch_id, type, payload, target_agent_id, timeout_seconds, max_attempts,
                               source_module, source_id, requested_by)
  values (p_branch_id, p_type, coalesce(p_payload, '{}'::jsonb), p_target_agent_id,
          coalesce(p_timeout_seconds, (core.get_setting('agent.job_timeout_seconds', p_branch_id) #>> '{}')::int, 60),
          coalesce(p_max_attempts, (core.get_setting('agent.job_max_attempts', p_branch_id) #>> '{}')::int, 3),
          p_source_module, p_source_id, core.current_staff_id())
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function core.enqueue_agent_job(uuid, text, jsonb, uuid, integer, integer, text, uuid) from authenticated;

-- The "send ping" button: proves the whole loop (portal, database, agent, back) works.
create function core.send_agent_ping(p_agent_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_agent core.agents;
begin
  select * into v_agent from core.agents where id = p_agent_id and deleted_at is null;
  if v_agent.id is null or not core.has_permission('core.agents.manage', v_agent.branch_id) then
    raise exception 'You are not allowed to do this.' using errcode = '42501';
  end if;
  if v_agent.status <> 'active' then
    raise exception 'Only a paired agent can be pinged.' using errcode = '22023';
  end if;
  return core.enqueue_agent_job(v_agent.branch_id, 'ping', jsonb_build_object('sent_at', now()), v_agent.id, 30, 1, 'core', v_agent.id);
end $$;

-- Queued jobs are cancelled at once; a job already on an agent is asked to stop.
create function core.cancel_agent_job(p_job_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_job core.agent_jobs;
begin
  select * into v_job from core.agent_jobs where id = p_job_id and deleted_at is null for update;
  if v_job.id is null or not core.has_permission('core.agents.manage', v_job.branch_id) then
    raise exception 'You are not allowed to do this.' using errcode = '42501';
  end if;
  if v_job.status = 'queued' then
    update core.agent_jobs set status = 'cancelled', finished_at = now(), error = 'Cancelled.' where id = p_job_id;
    return 'cancelled';
  elsif v_job.status in ('claimed', 'running') then
    update core.agent_jobs set cancel_requested = true where id = p_job_id;
    return 'cancel_requested';
  end if;
  raise exception 'This job has already finished.' using errcode = '22023';
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Row Level Security and privileges. Nothing here is written directly by a client: only the functions above write.
-- ---------------------------------------------------------------------------------------------------------------
grant select on core.agents, core.agent_status, core.agent_jobs to authenticated;
grant select (id, agent_id, branch_id, expires_at, used_at, created_at, deleted_at) on core.agent_pairing_codes to authenticated;
grant all on core.agents, core.agent_status, core.agent_pairing_codes, core.agent_jobs to service_role;

create policy agents_select on core.agents for select to authenticated
  using (core.has_permission('core.agents.view', branch_id) or id = core.current_agent_id());
create policy agent_status_select on core.agent_status for select to authenticated
  using (core.has_permission('core.agents.view', branch_id) or agent_id = core.current_agent_id());
create policy agent_pairing_codes_select on core.agent_pairing_codes for select to authenticated
  using (core.has_permission('core.agents.manage', branch_id));
create policy agent_jobs_select on core.agent_jobs for select to authenticated
  using (core.has_permission('core.agents.view', branch_id)
         or (branch_id = core.current_agent_branch_id()
             and (target_agent_id is null or target_agent_id = core.current_agent_id())));

-- Portal list: one row per agent with an Online/Offline answer worked out on the server.
create view core.agent_overview with (security_invoker = true) as
  select a.id, a.branch_id, a.name, a.status, a.paired_at, a.revoked_at, a.created_at,
         s.hostname, s.version, s.capabilities, s.free_disk_bytes, s.last_heartbeat_at,
         (a.status = 'active' and s.last_heartbeat_at is not null and s.last_heartbeat_at >
            now() - make_interval(secs => coalesce((core.get_setting('agent.offline_after_seconds', a.branch_id) #>> '{}')::int, 150))) as online,
         (select max(c.expires_at) from core.agent_pairing_codes c
           where c.agent_id = a.id and c.used_at is null and c.deleted_at is null and c.expires_at > now()) as pairing_expires_at
  from core.agents a
  left join core.agent_status s on s.agent_id = a.id
  where a.deleted_at is null;
grant select on core.agent_overview to authenticated;

-- M0 allowed ANY signed-in login to read a few reference tables. Agents are signed-in logins too (without a staff
-- row), so those policies now require a staff member. Nothing changes for staff.
drop policy roles_select on core.roles;
create policy roles_select on core.roles for select to authenticated using (core.current_staff_id() is not null);
drop policy permissions_select on core.permissions;
create policy permissions_select on core.permissions for select to authenticated using (core.current_staff_id() is not null);
drop policy role_permissions_select on core.role_permissions;
create policy role_permissions_select on core.role_permissions for select to authenticated using (core.current_staff_id() is not null);
drop policy modules_select on core.modules;
create policy modules_select on core.modules for select to authenticated using (core.current_staff_id() is not null);
drop policy notification_channels_select on core.notification_channels;
create policy notification_channels_select on core.notification_channels for select to authenticated using (core.current_staff_id() is not null);
drop policy settings_select on core.settings;
create policy settings_select on core.settings for select to authenticated
  using (core.current_staff_id() is not null and (branch_id is null or branch_id in (select core.user_branch_ids())));

-- New jobs reach agents instantly through Realtime (RLS decides who receives which row).
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table core.agent_jobs;
  end if;
end $$;
