-- RLS and permission tests for M0. Runs inside one transaction and rolls back.
-- Run:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls.sql
\set ON_ERROR_STOP on
begin;

create schema tests;
grant usage on schema tests to public;

create table tests.users (name text primary key, user_id uuid not null, staff_id uuid not null);
grant select on tests.users to public;

create function tests.uid(p_name text) returns uuid language sql stable as $$ select user_id from tests.users where name = p_name $$;
create function tests.sid(p_name text) returns uuid language sql stable as $$ select staff_id from tests.users where name = p_name $$;

create function tests.login(p_name text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', tests.uid(p_name), 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end $$;
create function tests.login_anon() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', true);
  execute 'set local role anon';
end $$;
create function tests.logout() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
end $$;

create function tests.pass(p_name text) returns void language plpgsql as $$ begin raise notice 'ok   - %', p_name; end $$;
create function tests.ok(p_name text, p_cond boolean) returns void language plpgsql as $$
begin
  if p_cond is not true then raise exception 'FAIL - %', p_name; end if;
  perform tests.pass(p_name);
end $$;
create function tests.n(p_sql text) returns bigint language plpgsql as $$
declare v bigint; begin execute 'select count(*) from (' || p_sql || ') q' into v; return v; end $$;
create function tests.count_is(p_name text, p_sql text, p_expected bigint) returns void language plpgsql as $$
declare v bigint := tests.n(p_sql);
begin
  if v is distinct from p_expected then raise exception 'FAIL - % (expected %, got %)', p_name, p_expected, v; end if;
  perform tests.pass(p_name);
end $$;
create function tests.affected_is(p_name text, p_sql text, p_expected bigint) returns void language plpgsql as $$
declare v bigint;
begin
  execute p_sql; get diagnostics v = row_count;
  if v <> p_expected then raise exception 'FAIL - % (expected % rows changed, got %)', p_name, p_expected, v; end if;
  perform tests.pass(p_name);
end $$;
create function tests.throws(p_name text, p_sql text, p_state text default null) returns void language plpgsql as $$
declare v_state text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if p_state is not null and v_state <> p_state then
      raise exception 'FAIL - % (expected sqlstate %, got %)', p_name, p_state, v_state;
    end if;
    perform tests.pass(p_name); return;
  end;
  raise exception 'FAIL - % (expected an error, none raised)', p_name;
end $$;
grant execute on all functions in schema tests to public;

-- ---------------------------------------------------------------- fixtures (as superuser)
select id as b1 from core.branches where code = 'B1' \gset
select id as b2 from core.branches where code = 'B2' \gset

insert into core.roles (key, display_name, scope, sort_order) values ('visitor', 'Visitor', 'branch', 900);

create function tests.mk_staff(p_name text, p_role text, p_branches text[], p_active boolean default true, p_active_to date default null)
returns void language plpgsql as $$
declare v_user uuid := gen_random_uuid(); v_staff uuid; v_code text;
begin
  insert into auth.users (id, email) values (v_user, p_name || '@test.nkps');
  insert into core.staff (user_id, full_name, email, active, must_change_password)
    values (v_user, p_name, p_name || '@test.nkps', p_active, true) returning id into v_staff;
  foreach v_code in array p_branches loop
    insert into core.staff_branch_assignments (staff_id, branch_id, role_id, active_from, active_to)
    select v_staff, b.id, r.id, current_date - 30, p_active_to
      from core.branches b, core.roles r where b.code = v_code and r.key = p_role;
  end loop;
  insert into tests.users values (p_name, v_user, v_staff);
end $$;

select tests.mk_staff('admin',     'super_admin', array['B1','B2']);
select tests.mk_staff('chairman',  'chairman',    array['B1']);
select tests.mk_staff('principal', 'principal',   array['B1']);
select tests.mk_staff('teacher_a', 'teacher',     array['B1']);
select tests.mk_staff('teacher_b', 'teacher',     array['B2']);
select tests.mk_staff('both',      'teacher',     array['B1','B2']);
select tests.mk_staff('visitor',   'visitor',     array['B1']);
select tests.mk_staff('ghost',     'teacher',     array['B1'], false);
select tests.mk_staff('expired',   'teacher',     array['B1'], true, current_date - 1);
select tests.mk_staff('sens',      'teacher',     array['B1']);

insert into core.settings (key, value, value_type, branch_id) values ('test.branch_only', '"b2 secret"', 'text', :'b2');
insert into core.notifications (staff_id, title) select staff_id, 'for teacher_b' from tests.users where name = 'teacher_b';

-- ---------------------------------------------------------------- 1. branch isolation
select tests.login('teacher_a');
select tests.count_is('teacher in A sees exactly one branch', 'select 1 from core.branches', 1);
select tests.count_is('teacher in A cannot read branch B', format('select 1 from core.branches where id = %L', :'b2'), 0);
select tests.count_is('teacher in A cannot read branch B module rows', format('select 1 from core.branch_modules where branch_id = %L', :'b2'), 0);
select tests.count_is('teacher in A cannot read branch B settings override', 'select 1 from core.settings where key = ''test.branch_only''', 0);
select tests.affected_is('teacher in A cannot update branch B', format('update core.branches set name = ''x'' where id = %L', :'b2'), 0);
select tests.affected_is('teacher in A cannot update own branch either', format('update core.branches set name = ''x'' where id = %L', :'b1'), 0);
select tests.throws('teacher in A cannot write branch B module toggle',
  format('insert into core.branch_modules (branch_id, module_id) select %L, id from core.modules limit 1', :'b2'), '42501');
select tests.throws('teacher cannot create a branch', 'insert into core.branches (name, code) values (''Evil'', ''EV'')', '42501');
select tests.logout();

-- ---------------------------------------------------------------- 2. staff with two assignments
select tests.login('both');
select tests.count_is('two-branch teacher sees both branches', 'select 1 from core.branches', 2);
select tests.count_is('two-branch teacher sees both branch override settings', 'select 1 from core.settings where key = ''test.branch_only''', 1);
select tests.ok('two-branch teacher has exams.result.enter in B1', core.has_permission('exams.result.enter', :'b1'));
select tests.ok('two-branch teacher has exams.result.enter in B2', core.has_permission('exams.result.enter', :'b2'));
select tests.logout();

-- ---------------------------------------------------------------- 3. IT Admin and Chairman
select tests.login('admin');
select tests.count_is('IT Admin sees all branches', 'select 1 from core.branches', 2);
select tests.count_is('IT Admin sees all staff', 'select 1 from core.staff', 10);
select tests.ok('IT Admin holds any permission in any branch', core.has_permission('exams.result.unlock', :'b2'));
select tests.ok('IT Admin has sensitive student permission', core.has_permission('students.sensitive.view', :'b1'));
select tests.logout();

select tests.login('chairman');
select tests.count_is('Chairman (assigned to A only) reads all branches', 'select 1 from core.branches', 2);
select tests.ok('Chairman can view results in branch B', core.has_permission('exams.result.view', :'b2'));
select tests.ok('Chairman cannot enter results', not core.has_permission('exams.result.enter', :'b1'));
select tests.ok('Chairman has no sensitive student access', not core.has_permission('students.sensitive.view', :'b1'));
select tests.affected_is('Chairman cannot edit a branch', format('update core.branches set name = ''x'' where id = %L', :'b1'), 0);
select tests.throws('Chairman cannot create staff', 'select core.admin_create_staff(gen_random_uuid(), ''x'', ''x@y.z'', null, null, ''[]''::jsonb)', '42501');
select tests.logout();

-- ---------------------------------------------------------------- 4. role permissions per branch
select tests.login('teacher_a');
select tests.ok('teacher approves papers in own branch', core.has_permission('exams.paper.approve', :'b1'));
select tests.ok('teacher cannot approve in other branch', not core.has_permission('exams.paper.approve', :'b2'));
select tests.ok('teacher has no audit access', not core.has_permission('core.audit.view', :'b1'));
select tests.ok('teacher has no sensitive student access', not core.has_permission('students.sensitive.view', :'b1'));
select tests.logout();
select tests.login('principal');
select tests.ok('principal manages exams in own branch', core.has_permission('exams.exam.manage', :'b1'));
select tests.ok('principal not in other branch', not core.has_permission('exams.exam.manage', :'b2'));
select tests.logout();

-- ---------------------------------------------------------------- 5. escalation attempts and audit protection
select tests.login('teacher_a');
select tests.count_is('teacher cannot read the audit log', 'select 1 from core.audit_log', 0);
select tests.throws('teacher cannot write the audit log', 'insert into core.audit_log (table_schema, table_name, action) values (''core'', ''x'', ''insert'')', '42501');
select tests.throws('teacher cannot edit the audit log', 'update core.audit_log set reason = ''x''', '42501');
select tests.affected_is('teacher cannot change roles', 'update core.roles set display_name = ''Hacked''', 0);
select tests.throws('teacher cannot add role permissions', 'insert into core.role_permissions (role_id, permission_id) select r.id, p.id from core.roles r, core.permissions p where r.key = ''teacher'' and p.key = ''core.audit.view''', '42501');
select tests.throws('teacher cannot self-grant a permission',
  format('insert into core.user_permissions (staff_id, permission_id) select %L, id from core.permissions where key = ''students.sensitive.view''', tests.sid('teacher_a')), '42501');
select tests.throws('nobody can write permission keys from the client', 'insert into core.permissions (key, module) values (''core.evil.do'', ''core'')', '42501');
select tests.throws('teacher cannot send a test notification', 'select core.send_test_notification()', '42501');
select tests.throws('teacher cannot emit an event for another branch', format('select core.emit_event(''test.thing'', %L, ''{}'')', :'b2'), '42501');
select tests.throws('teacher cannot emit a school-wide event', 'select core.emit_event(''test.thing'', null, ''{}'')', '42501');
select tests.ok('teacher can emit an event in own branch', core.emit_event('test.thing', :'b1', '{"a":1}') is not null);
select tests.throws('viewing a sensitive record needs a reason', format('select core.log_view(''academics.student_sensitive'', %L, '' '')', gen_random_uuid()), '22023');
select tests.logout();

select tests.login_anon();
select tests.throws('anonymous users cannot read core tables', 'select 1 from core.branches', '42501');
select tests.ok('anonymous users can call keep_alive', public.keep_alive() is not null);
select tests.logout();

-- ---------------------------------------------------------------- 6. staff visibility
select tests.login('teacher_a');
select tests.count_is('teacher sees only themself in staff', 'select 1 from core.staff', 1);
select tests.logout();
select tests.login('principal');
select tests.count_is('principal sees a teacher of own branch', format('select 1 from core.staff where id = %L', tests.sid('teacher_a')), 1);
select tests.count_is('principal cannot see a branch-B-only teacher', format('select 1 from core.staff where id = %L', tests.sid('teacher_b')), 0);
select tests.logout();

-- ---------------------------------------------------------------- 7. inactive and expired people lose access
select tests.login('ghost');
select tests.count_is('deactivated staff sees no branches', 'select 1 from core.branches', 0);
select tests.ok('deactivated staff has no permissions', not core.has_permission('core.files.read', :'b1'));
select tests.logout();
select tests.login('expired');
select tests.count_is('expired assignment sees no branches', 'select 1 from core.branches', 0);
select tests.ok('expired assignment has no permissions', not core.has_permission('attendance.own.view', :'b1'));
select tests.logout();

-- ---------------------------------------------------------------- 8. per-user grants with expiry
select tests.login('admin');
insert into core.user_permissions (staff_id, permission_id, branch_id, expires_at, reason)
  select tests.sid('teacher_a'), id, :'b1', now() + interval '1 hour', 'test' from core.permissions where key = 'core.audit.view';
select tests.logout();
select tests.ok('granter is recorded as the admin', (select granted_by from core.user_permissions limit 1) = tests.sid('admin'));
select tests.login('teacher_a');
select tests.ok('grant gives permission in the granted branch', core.has_permission('core.audit.view', :'b1'));
select tests.ok('grant does not leak to another branch', not core.has_permission('core.audit.view', :'b2'));
select tests.ok('teacher can now read audit rows of own branch', tests.n('select 1 from core.audit_log') > 0);
select tests.count_is('...but only rows of own branch', format('select 1 from core.audit_log where branch_id is distinct from %L', :'b1'), 0);
select tests.logout();
update core.user_permissions set expires_at = now() - interval '1 minute';
select tests.login('teacher_a');
select tests.ok('expired grant stops working', not core.has_permission('core.audit.view', :'b1'));
select tests.count_is('expired grant: audit log closed again', 'select 1 from core.audit_log', 0);
select tests.logout();

-- ---------------------------------------------------------------- 9. notifications
select tests.login('admin');
select tests.ok('IT Admin can send a test notification', core.send_test_notification() is not null);
select tests.count_is('IT Admin sees own test notification', 'select 1 from core.notifications', 1);
select tests.count_is('test event was written to the outbox', 'select 1 from core.events where type = ''test.notification''', 1);
select tests.logout();
select tests.login('teacher_b');
select tests.count_is('teacher sees only own notifications', 'select 1 from core.notifications', 1);
select tests.affected_is('teacher can mark own notification read', 'update core.notifications set read_at = now()', 1);
select tests.throws('teacher cannot edit notification text', 'update core.notifications set title = ''x''', '42501');
select tests.logout();
select tests.login('teacher_a');
select tests.affected_is('teacher cannot touch other people''s notifications', 'update core.notifications set read_at = now()', 0);
select tests.logout();

-- ---------------------------------------------------------------- 10. audit trail, soft delete
select tests.login('admin');
insert into core.branches (name, code, created_by) values ('Test Branch', 'B9', tests.sid('teacher_a'));
select tests.logout();
select tests.ok('created_by is set by the server, not the client',
  (select created_by from core.branches where code = 'B9') = tests.sid('admin'));
select tests.ok('audit log shows who created the record',
  exists (select 1 from core.audit_log a join core.branches b on b.id = a.row_id
          where b.code = 'B9' and a.action = 'insert' and a.actor_staff_id = tests.sid('admin')));
select tests.login('admin');
update core.branches set deleted_at = now() where code = 'B9';
select tests.logout();
select tests.ok('soft delete is audited as soft_delete',
  exists (select 1 from core.audit_log a join core.branches b on b.id = a.row_id where b.code = 'B9' and a.action = 'soft_delete'));
select tests.throws('hard delete is blocked', 'delete from core.branches where code = ''B9''', 'P0001');
select tests.throws('audit log is append-only even for the owner', 'update core.audit_log set reason = ''x''', 'P0001');
select tests.throws('system roles cannot be renamed', 'update core.roles set key = ''boss'' where key = ''super_admin''', '42501');

-- ---------------------------------------------------------------- 11. admin creates staff (what the Edge Function calls)
insert into auth.users (id, email) values (gen_random_uuid(), 'new.teacher@test.nkps') returning id as nt_user \gset
select tests.login('admin');
select tests.ok('IT Admin creates a teacher in both branches',
  core.admin_create_staff(:'nt_user', 'New Teacher', 'new.teacher@test.nkps', null, null,
    jsonb_build_array(jsonb_build_object('branch_id', :'b1', 'role_key', 'teacher', 'designation', 'Maths'),
                      jsonb_build_object('branch_id', :'b2', 'role_key', 'teacher'))) is not null);
select tests.count_is('new teacher has two assignments', 'select 1 from core.staff_branch_assignments a join core.staff s on s.id = a.staff_id where s.email = ''new.teacher@test.nkps''', 2);
select tests.ok('new teacher must change password at first login', (select must_change_password from core.staff where email = 'new.teacher@test.nkps'));
select tests.throws('unknown role is rejected', format('select core.admin_create_staff(gen_random_uuid(), ''x'', ''x@y.z'', null, null, %L::jsonb)', jsonb_build_array(jsonb_build_object('branch_id', :'b1', 'role_key', 'nope'))), null);
select tests.logout();
select tests.login('teacher_a');
select tests.throws('teacher cannot create staff', 'select core.admin_create_staff(gen_random_uuid(), ''x'', ''x@y.z'', null, null, ''[]''::jsonb)', '42501');
select tests.logout();

-- my_access reflects reality
select tests.login('both');
select tests.ok('my_access lists both branches', jsonb_array_length(core.my_access() -> 'branches') = 2);
select tests.ok('my_access lists teacher permissions per branch', (core.my_access() #> array['permissions', :'b2']) ? 'exams.result.enter');
select tests.ok('my_access says not IT Admin', (core.my_access() ->> 'is_it_admin') = 'false');
select core.complete_password_change();
select tests.ok('password-change flag cleared for self', not (core.my_access() #>> '{staff,must_change_password}')::boolean);
select tests.logout();
select tests.ok('...and only for self', (select must_change_password from core.staff where id = tests.sid('teacher_a')));
select tests.login('admin');
select tests.ok('IT Admin my_access exposes the role label', (core.my_access() #>> '{roles,0,display_name}') = 'IT Admin');
select tests.logout();

-- bootstrap is idempotent
select core.bootstrap_it_admin(tests.uid('admin'), 'admin@test.nkps', 'admin');
select core.bootstrap_it_admin(tests.uid('admin'), 'admin@test.nkps', 'admin');
select tests.count_is('bootstrap_it_admin twice leaves one staff row', format('select 1 from core.staff where user_id = %L', tests.uid('admin')), 1);
select tests.count_is('...and one super_admin assignment per branch', format('select 1 from core.staff_branch_assignments where staff_id = %L and deleted_at is null and role_id = (select id from core.roles where key = ''super_admin'')', tests.sid('admin')), 2);
select tests.login('teacher_a');
select tests.throws('bootstrap_it_admin is not callable by staff', 'select core.bootstrap_it_admin(gen_random_uuid(), ''a@b.c'', ''x'')', '42501');
select tests.throws('notify is not callable by staff', format('select core.notify(%L, ''x'')', tests.sid('teacher_a')), '42501');
select tests.logout();

-- ---------------------------------------------------------------- 12. module registry triggers
select tests.login('admin');
insert into core.modules (key, name) values ('fees', 'Fees');
select tests.logout();
select tests.count_is('a new module gets a toggle row for every live branch (not the deleted one)',
  'select 1 from core.branch_modules bm join core.modules m on m.id = bm.module_id where m.key = ''fees'' and bm.deleted_at is null', 2);
select tests.login('admin');
update core.branch_modules set enabled = false where module_id = (select id from core.modules where key = 'fees') and branch_id = :'b2';
select tests.logout();
select tests.login('teacher_a');
select tests.affected_is('teacher cannot toggle modules', 'update core.branch_modules set enabled = false', 0);
select tests.logout();

-- ---------------------------------------------------------------- 13. file service
select tests.login('teacher_a');
select tests.ok('teacher registers a photo upload (pending)', (core.register_file('nkps-private', :'b1', 'photo', 'image/webp', 'a.webp', 4000000, 4100000, repeat('a', 64), 'academics') ->> 'duplicate') = 'false');
select tests.throws('file over the size limit is refused', format('select core.register_file(''nkps-private'', %L, ''scan'', ''image/jpeg'', ''big.jpg'', 6000000, 6000000, %L)', :'b1', repeat('b', 64)), '54000');
select tests.throws('disallowed file type is refused', format('select core.register_file(''nkps-private'', %L, ''doc'', ''application/x-msdownload'', ''x.exe'', 1000, 1000, %L)', :'b1', repeat('c', 64)), '22023');
select tests.throws('cannot upload into another branch', format('select core.register_file(''nkps-private'', %L, ''photo'', ''image/webp'', ''a.webp'', 1000, 1000, %L)', :'b2', repeat('d', 64)), '42501');
select tests.throws('sensitive bucket needs the sensitive permission', format('select core.register_file(''nkps-sensitive'', %L, ''id_proof'', ''image/jpeg'', ''id.jpg'', 1000, 1000, %L)', :'b1', repeat('e', 64)), '42501');
select tests.throws('bad checksum is refused', format('select core.register_file(''nkps-private'', %L, ''photo'', ''image/webp'', ''a.webp'', 1000, 1000, ''xyz'')', :'b1'), '22023');
select tests.ok('owner may authorise the upload link', (core.authorize_file((select id from core.files where sha256 = repeat('a', 64)), 'upload') ->> 'allowed') = 'true');
select tests.throws('a wrong size cannot be confirmed', format('select core.confirm_file_upload(%L, 123)', (select id from core.files where sha256 = repeat('a', 64))), '22023');
select core.confirm_file_upload((select id from core.files where sha256 = repeat('a', 64)), 4000000);
select tests.ok('file is ready after confirmation', (select upload_status from core.files where sha256 = repeat('a', 64)) = 'ready');
select tests.ok('identical file is reused, not stored twice',
  (core.register_file('nkps-private', :'b1', 'photo', 'image/webp', 'copy.webp', 4000000, 4000000, repeat('a', 64)) ->> 'duplicate') = 'true');
select tests.ok('a ready file can no longer be given an upload link', (core.authorize_file((select id from core.files where sha256 = repeat('a', 64)), 'upload') ->> 'allowed') = 'false');
select tests.logout();
select id as f1 from core.files where sha256 = repeat('a', 64) \gset

select tests.login('both');
select tests.ok('same-branch colleague may download', (core.authorize_file(:'f1', 'download') ->> 'allowed') = 'true');
select tests.ok('link lifetime is within 60 to 120 seconds', (core.authorize_file(:'f1', 'download') ->> 'ttl_seconds')::int between 60 and 120);
select tests.ok('colleague cannot get an upload link for it', (core.authorize_file(:'f1', 'upload') ->> 'allowed') = 'false');
select tests.logout();
select tests.login('teacher_b');
select tests.ok('other branch is refused', (core.authorize_file(:'f1', 'download') ->> 'allowed') = 'false');
select tests.count_is('other branch cannot even see the file record', 'select 1 from core.files', 0);
select tests.logout();
select tests.login('visitor');
select tests.ok('user without permission gets a refusal', (core.authorize_file(:'f1', 'download') ->> 'allowed') = 'false');
select tests.logout();
select tests.login('principal');
select tests.ok('storage numbers need core.storage.view', not core.has_permission('core.storage.view', :'b1'));
select tests.throws('principal cannot read storage summary', 'select core.storage_summary()', '42501');
select tests.logout();

-- sensitive documents: only with the permission, and every download is logged
select tests.login('admin');
select core.confirm_file_upload((core.register_file('nkps-sensitive', :'b1', 'id_proof', 'image/jpeg', 'id.jpg', 2000, 2000, repeat('f', 64)) ->> 'file_id')::uuid, 2000);
select tests.logout();
select id as f2 from core.files where sha256 = repeat('f', 64) \gset
select tests.login('teacher_a');
select tests.ok('teacher refused a sensitive document', (core.authorize_file(:'f2', 'download') ->> 'allowed') = 'false');
select tests.logout();
insert into core.user_permissions (staff_id, permission_id, branch_id) select tests.sid('sens'), id, :'b1' from core.permissions where key = 'students.sensitive.view';
select tests.login('sens');
select tests.ok('granted user may open the sensitive document', (core.authorize_file(:'f2', 'download') ->> 'allowed') = 'true');
select tests.logout();
select tests.ok('the sensitive download was audit-logged',
  exists (select 1 from core.audit_log where action = 'view' and row_id = :'f2' and actor_staff_id = tests.sid('sens')));

-- thumbnails link to their photo
select tests.login('teacher_a');
select core.confirm_file_upload((core.register_file('nkps-private', :'b1', 'photo_thumb', 'image/webp', 't.webp', 3000, 3000, repeat('7', 64), 'academics', null, :'f1') ->> 'file_id')::uuid, 3000);
select tests.logout();
select tests.ok('photo points at its thumbnail', (select thumb_file_id from core.files where id = :'f1') is not null);

-- ---------------------------------------------------------------- 14. storage quota levels
select tests.login('admin');
select tests.ok('storage summary counts ready files', (core.storage_summary() ->> 'used_bytes')::bigint = 4000000 + 3000 + 2000);
select tests.ok('level is ok when far below the limit', (core.storage_summary() ->> 'level') = 'ok');
select tests.logout();
update core.settings set value = '6000000' where key = 'storage.hot_limit_bytes';   -- 4,005,000 / 6,000,000 = 66.75 %
select tests.login('admin'); select tests.ok('66 percent is still ok', (core.storage_summary() ->> 'level') = 'ok'); select tests.logout();
update core.settings set value = '5500000' where key = 'storage.hot_limit_bytes';   -- 72.8 %
select tests.login('admin'); select tests.ok('72 percent raises a warning', (core.storage_summary() ->> 'level') = 'warning'); select tests.logout();
update core.settings set value = '4600000' where key = 'storage.hot_limit_bytes';   -- 87 %
select tests.login('admin'); select tests.ok('87 percent is critical', (core.storage_summary() ->> 'level') = 'critical'); select tests.logout();

-- ---------------------------------------------------------------- 15. Unicode round trip (English, Odia, Hindi)
select tests.login('admin');
update core.staff set full_name = 'ସୁମିତ୍ରା ପଟ୍ଟନାୟକ / अनिता शर्मा / Anita Sharma' where id = tests.sid('teacher_a');
select tests.ok('Odia, Hindi and English text round-trips',
  (select full_name from core.staff where id = tests.sid('teacher_a')) = 'ସୁମିତ୍ରା ପଟ୍ଟନାୟକ / अनिता शर्मा / Anita Sharma');
select tests.logout();
select tests.ok('database encoding is UTF-8', (select pg_encoding_to_char(encoding) from pg_database where datname = current_database()) = 'UTF8');

\echo ALL RLS TESTS PASSED
rollback;
