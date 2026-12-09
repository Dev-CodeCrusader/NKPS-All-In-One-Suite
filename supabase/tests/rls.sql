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

-- ================================================================ M1: Local Agents
create function tests.as_service() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); execute 'set local role service_role'; end $$;
create function tests.mk_agent(p_name text, p_branch text) returns uuid language plpgsql as $$
declare v_user uuid := gen_random_uuid(); v_agent uuid; v_b uuid;
begin
  select id into v_b from core.branches where code = p_branch;
  insert into auth.users (id, email) values (v_user, p_name || '@agents.test');
  insert into core.agents (branch_id, name, status, auth_user_id, paired_at) values (v_b, p_name, 'active', v_user, now()) returning id into v_agent;
  insert into core.agent_status (agent_id, branch_id, hostname, version, last_heartbeat_at) values (v_agent, v_b, p_name || '-pc', '1.0.0', now());
  insert into tests.users values (p_name, v_user, v_agent);
  return v_agent;
end $$;
grant execute on function tests.as_service(), tests.mk_agent(text, text) to public;

-- ---------------------------------------------------------------- 16. pairing
select tests.login('teacher_a');
select tests.throws('a teacher cannot add an agent', format('select core.create_agent(%L, ''Sneaky'')', :'b1'), '42501');
select tests.logout();
select tests.login('principal');
select tests.throws('a principal cannot add an agent', format('select core.create_agent(%L, ''Sneaky'')', :'b1'), '42501');
select tests.logout();

select tests.login('admin');
select tests.throws('an empty agent name is refused', format('select core.create_agent(%L, ''   '')', :'b1'), '22023');
select (core.create_agent(:'b1', 'Front office') ->> 'pairing_code') as code1 \gset
select (core.create_agent(:'b1', 'Staff room') ->> 'pairing_code') as code_staff \gset
select tests.ok('the pairing code looks like XXXXX-XXXXX without look-alike characters', :'code1' ~ '^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$');
select tests.ok('two codes are different', :'code1' <> :'code_staff');
select tests.throws('the same name twice in a branch is refused', format('select core.create_agent(%L, ''front OFFICE'')', :'b1'), '23505');
select (core.create_agent(:'b2', 'Front office') ->> 'agent_id') as agent_b2_name \gset
select tests.pass('the same name in another branch is fine');
select tests.ok('a new agent is pending', (select status from core.agents where name = 'Front office' and branch_id = :'b1') = 'pending');
select tests.ok('the code lives about 15 minutes',
  (select expires_at between now() + interval '14 minutes' and now() + interval '16 minutes' from core.agent_pairing_codes c join core.agents a on a.id = c.agent_id where a.name = 'Front office' and a.branch_id = :'b1' and c.deleted_at is null));
select tests.throws('IT Admin cannot read the code hash', 'select code_hash from core.agent_pairing_codes', '42501');
select tests.count_is('IT Admin can read code expiry (no hash)', 'select expires_at from core.agent_pairing_codes', 3);
select tests.logout();
select tests.ok('the code is never stored in clear',
  not exists (select 1 from core.agent_pairing_codes where code_hash = :'code1' or code_hash = replace(:'code1', '-', ''))
  and exists (select 1 from core.agent_pairing_codes where code_hash = core.hash_pairing_code(:'code1')));

select tests.login('admin');
select tests.throws('a login cannot redeem a code', format('select core.agent_redeem_pairing(%L)', :'code1'), '42501');
select tests.throws('a login cannot complete a pairing', format('select core.agent_complete_registration(%L, gen_random_uuid(), ''h'', ''1'', ''[]'')', gen_random_uuid()), '42501');
select tests.throws('a login cannot call the agent lookup', format('select core.agent_lookup(%L)', gen_random_uuid()), '42501');
select tests.throws('a login cannot enqueue a job directly', format('select core.enqueue_agent_job(%L, ''ping'')', :'b1'), '42501');
select tests.logout();

select tests.as_service();
select tests.ok('a wrong code gives nothing', core.agent_redeem_pairing('AAAAA-AAAAA') is null);
select tests.ok('the real code works (lower case, no dash is accepted)', (core.agent_redeem_pairing(lower(replace(:'code1', '-', ''))) ->> 'agent_id') is not null);
select tests.ok('a code works only once', core.agent_redeem_pairing(:'code1') is null);
update core.agent_pairing_codes set expires_at = now() - interval '1 second' where code_hash = core.hash_pairing_code(:'code_staff');
select tests.ok('an expired code gives nothing', core.agent_redeem_pairing(:'code_staff') is null);
select tests.logout();

select tests.login('admin');
select (core.new_pairing_code(a.id) ->> 'pairing_code') as code_staff2 from core.agents a where a.name = 'Staff room' \gset
select (core.new_pairing_code(a.id) ->> 'pairing_code') as code_staff3 from core.agents a where a.name = 'Staff room' \gset
select tests.logout();
select tests.as_service();
select tests.ok('a newer code replaces the older one', core.agent_redeem_pairing(:'code_staff2') is null);
select tests.ok('the newest code works', core.agent_redeem_pairing(:'code_staff3') is not null);
select tests.logout();

-- complete pairing for "Front office" (what the agent-register function does)
select a.id as front_id from core.agents a where a.name = 'Front office' and a.branch_id = :'b1' \gset
insert into auth.users (id, email) values ('aaaaaaaa-0000-4000-8000-000000000001', 'front@agents.test');
select tests.as_service();
select core.agent_complete_registration(:'front_id', 'aaaaaaaa-0000-4000-8000-000000000001', 'FRONT-PC', '1.0.0', '["ping"]'::jsonb);
select tests.ok('pairing activates the agent', (select status from core.agents where id = :'front_id') = 'active');
select tests.throws('an agent cannot be paired twice', format('select core.agent_complete_registration(%L, %L, ''h'', ''1'', ''[]'')', :'front_id', 'aaaaaaaa-0000-4000-8000-000000000001'), '22023');
select tests.ok('agent_lookup tells the sign-in function what it needs', (core.agent_lookup(:'front_id') ->> 'status') = 'active');
select tests.logout();
select tests.ok('the first heartbeat row exists after pairing', (select version from core.agent_status where agent_id = :'front_id') = '1.0.0');

select tests.login('admin');
select tests.throws('a paired agent cannot get a new pairing code', format('select core.new_pairing_code(%L)', :'front_id'), '22023');
select tests.logout();

-- ---------------------------------------------------------------- 17. who may see agents
select tests.login('teacher_a');
select tests.count_is('a teacher sees no agents', 'select 1 from core.agents', 0);
select tests.count_is('a teacher sees no agent status', 'select 1 from core.agent_status', 0);
select tests.count_is('a teacher sees no jobs', 'select 1 from core.agent_jobs', 0);
select tests.count_is('a teacher sees no overview rows', 'select 1 from core.agent_overview', 0);
select tests.logout();
select tests.login('chairman');
select tests.count_is('the chairman does not see agents by default', 'select 1 from core.agents', 0);
select tests.logout();
select tests.login('admin');
select tests.count_is('IT Admin sees every agent (3 so far)', 'select 1 from core.agent_overview', 3);
select tests.ok('the overview marks a fresh heartbeat Online', (select online from core.agent_overview where id = :'front_id'));
select tests.ok('a pending agent shows when its code expires', (select pairing_expires_at is not null from core.agent_overview where name = 'Front office' and branch_id = :'b2'));
select tests.logout();
update core.agent_status set last_heartbeat_at = now() - interval '10 minutes' where agent_id = :'front_id';
select tests.login('admin');
select tests.ok('an old heartbeat shows Offline', not (select online from core.agent_overview where id = :'front_id'));
select tests.logout();

-- ---------------------------------------------------------------- 18. agent isolation
select tests.mk_agent('agent_a1', 'B1') as a1 \gset
select tests.mk_agent('agent_a2', 'B1') as a2 \gset
select tests.mk_agent('agent_b1', 'B2') as bb \gset
select core.enqueue_agent_job(:'b1', 'ping', '{"n":1}') as job_open_a \gset
select core.enqueue_agent_job(:'b1', 'ping', '{"n":2}', :'a2') as job_for_a2 \gset
select core.enqueue_agent_job(:'b2', 'ping', '{"n":3}') as job_open_b \gset

select tests.login('agent_a1');
select tests.count_is('an agent sees only its own agent row', 'select 1 from core.agents', 1);
select tests.count_is('an agent sees only open jobs of its own branch (not another branch, not a colleague''s)', 'select 1 from core.agent_jobs', 1);
select tests.ok('the visible job is the open one', (select id from core.agent_jobs) = :'job_open_a');
select tests.count_is('an agent reads no roles', 'select 1 from core.roles', 0);
select tests.count_is('an agent reads no permissions', 'select 1 from core.permissions', 0);
select tests.count_is('an agent reads no role permissions', 'select 1 from core.role_permissions', 0);
select tests.count_is('an agent reads no modules', 'select 1 from core.modules', 0);
select tests.count_is('an agent reads no settings', 'select 1 from core.settings', 0);
select tests.count_is('an agent reads no branches', 'select 1 from core.branches', 0);
select tests.count_is('an agent reads no staff', 'select 1 from core.staff', 0);
select tests.count_is('an agent reads no notification channels', 'select 1 from core.notification_channels', 0);
select tests.count_is('an agent reads no pairing codes', 'select expires_at from core.agent_pairing_codes', 0);
select tests.ok('an agent is not a staff member', core.current_staff_id() is null);
select tests.ok('an agent has no permissions', not core.has_permission('core.files.read'));
select tests.ok('an agent has no staff access summary', core.my_access() is null);
select tests.throws('an agent cannot write jobs directly', format('insert into core.agent_jobs (branch_id, type) values (%L, ''ping'')', :'b1'), '42501');
select tests.throws('an agent cannot edit jobs directly', format('update core.agent_jobs set status = ''done'' where id = %L', :'job_open_a'), '42501');
select tests.throws('an agent cannot edit agents directly', format('update core.agents set status = ''active'' where id = %L', :'a1'), '42501');
select tests.throws('an agent cannot add agents', format('select core.create_agent(%L, ''x'')', :'b1'), '42501');
select tests.throws('an agent cannot revoke an agent', format('select core.revoke_agent(%L)', :'a2'), '42501');
select tests.throws('an agent cannot queue jobs', format('select core.enqueue_agent_job(%L, ''ping'')', :'b1'), '42501');
select tests.throws('an agent cannot ping', format('select core.send_agent_ping(%L)', :'a2'), '42501');
select tests.logout();

select tests.login('teacher_a');
select tests.throws('staff cannot claim agent jobs', 'select core.claim_agent_job()', '42501');
select tests.throws('staff cannot send an agent heartbeat', 'select core.agent_heartbeat(''h'', ''1'', ''[]'', 1)', '42501');
select tests.throws('staff cannot read agent config', 'select core.agent_config()', '42501');
select tests.logout();
select tests.login_anon();
select tests.throws('the public cannot call the queue', 'select core.claim_agent_job()', '42501');
select tests.logout();

-- ---------------------------------------------------------------- 19. claiming
select tests.login('agent_a1');
select tests.ok('a type filter skips other kinds of job', core.claim_agent_job(array['print.pdf']) is null);
select tests.ok('a claim returns the open job of the branch', (core.claim_agent_job(array['ping']) ->> 'id')::uuid = :'job_open_a');
select tests.ok('the claimed job carries its payload and attempt', (select payload ->> 'n' = '1' and attempts = 1 and status = 'claimed' and agent_id = :'a1' from core.agent_jobs where id = :'job_open_a'));
select tests.ok('a colleague''s job and another branch''s job are not given out', core.claim_agent_job() is null);
select tests.logout();
select tests.login('agent_a2');
select tests.ok('a targeted job goes to its agent', (core.claim_agent_job() ->> 'id')::uuid = :'job_for_a2');
select tests.logout();
select tests.login('agent_b1');
select tests.ok('the other branch''s agent gets the other branch''s job', (core.claim_agent_job() ->> 'id')::uuid = :'job_open_b');
select tests.logout();

-- many jobs, many claims: never the same job twice
select core.enqueue_agent_job(:'b1', 'ping', jsonb_build_object('n', 10 + g)) from generate_series(1, 5) g;
select tests.login('agent_a1');
create temp table claimed_ids (id uuid);
grant all on claimed_ids to public;
insert into claimed_ids select (core.claim_agent_job() ->> 'id')::uuid from generate_series(1, 6);
select tests.ok('five jobs are claimed once each; the sixth claim finds nothing',
  (select count(id) = 5 and count(distinct id) = 5 from claimed_ids));
select tests.logout();
select core.enqueue_agent_job(:'b1', 'ping', '{}') as job_later \gset
update core.agent_jobs set run_after = now() + interval '1 hour' where id = :'job_later';
select tests.login('agent_a1');
select tests.ok('a job scheduled for later is not given out yet', core.claim_agent_job() is null);
select tests.logout();
update core.agent_jobs set status = 'cancelled' where id = :'job_later';

-- ---------------------------------------------------------------- 20. reporting results
select tests.login('agent_a2');
select tests.throws('only the claiming agent can report on a job', format('select core.report_agent_job(%L, ''done'')', :'job_open_a'), '42501');
select tests.throws('an unknown outcome is refused', format('select core.report_agent_job(%L, ''maybe'')', :'job_for_a2'), '22023');
select tests.throws('a result over 64 KB is refused', format('select core.report_agent_job(%L, ''done'', jsonb_build_object(''x'', repeat(''a'', 70000)))', :'job_for_a2'), '54000');
select tests.ok('claimed becomes running', (core.report_agent_job(:'job_for_a2', 'running') ->> 'status') = 'running');
select tests.ok('running becomes done with a result', (core.report_agent_job(:'job_for_a2', 'done', '{"pong":true}') ->> 'status') = 'done');
select tests.ok('the result is stored with a finish time', (select result ->> 'pong' = 'true' and finished_at is not null from core.agent_jobs where id = :'job_for_a2'));
select tests.ok('reporting again after it finished changes nothing', (core.report_agent_job(:'job_for_a2', 'failed', null, 'late') ->> 'ignored') = 'true');
select tests.ok('a finished job stays done', (select status from core.agent_jobs where id = :'job_for_a2') = 'done');
select tests.logout();

-- retry with delay, then permanent failure
select core.enqueue_agent_job(:'b1', 'flaky', '{}', null, 30, 2) as job_flaky \gset
select tests.login('agent_a1');
select tests.ok('the flaky job is claimed (try 1)', (core.claim_agent_job(array['flaky']) ->> 'id')::uuid = :'job_flaky');
select tests.ok('a failure with retry goes back to the queue', (core.report_agent_job(:'job_flaky', 'failed', null, 'printer busy', true) ->> 'status') = 'queued');
select tests.ok('the retry waits before it is offered again', core.claim_agent_job(array['flaky']) is null);
select tests.ok('the wait is about 30 seconds and the last error is kept', (select run_after > now() + interval '20 seconds' and error = 'printer busy' and agent_id is null from core.agent_jobs where id = :'job_flaky'));
select tests.logout();
update core.agent_jobs set run_after = now() where id = :'job_flaky';
select tests.login('agent_a1');
select tests.ok('after the wait it is claimed again (try 2)', (core.claim_agent_job(array['flaky']) ->> 'attempts')::int = 2);
select tests.ok('out of tries means failed for good', (core.report_agent_job(:'job_flaky', 'failed', null, 'printer jammed', true) ->> 'status') = 'failed');
select tests.logout();
select tests.login('admin');
select tests.ok('the failure reason is visible to IT Admin', (select error from core.agent_jobs where id = :'job_flaky') = 'printer jammed');
select tests.logout();

-- ---------------------------------------------------------------- 21. cancelling
select core.enqueue_agent_job(:'b1', 'slow', '{}') as job_q \gset
select core.enqueue_agent_job(:'b1', 'slow', '{}') as job_r \gset
select tests.login('teacher_a');
select tests.throws('a teacher cannot cancel a job', format('select core.cancel_agent_job(%L)', :'job_q'), '42501');
select tests.logout();
select tests.login('admin');
select tests.ok('a queued job is cancelled at once', core.cancel_agent_job(:'job_q') = 'cancelled');
select tests.ok('a cancelled job never gets claimed', (select status = 'cancelled' and finished_at is not null from core.agent_jobs where id = :'job_q'));
select tests.logout();
select tests.login('agent_a1');
select tests.ok('the agent claims the other slow job', (core.claim_agent_job(array['slow']) ->> 'id')::uuid = :'job_r');
select tests.logout();
select tests.login('admin');
select tests.ok('a running job is asked to stop', core.cancel_agent_job(:'job_r') = 'cancel_requested');
select tests.throws('a finished job cannot be cancelled', format('select core.cancel_agent_job(%L)', :'job_q'), '22023');
select tests.logout();
select tests.login('agent_a1');
select tests.ok('the agent can see the stop request', (select cancel_requested from core.agent_jobs where id = :'job_r'));
select tests.ok('the agent reports it stopped', (core.report_agent_job(:'job_r', 'cancelled', null, 'Stopped on request.') ->> 'status') = 'cancelled');
select tests.logout();

-- ---------------------------------------------------------------- 22. timeouts
select core.enqueue_agent_job(:'b1', 'hang', '{}', null, 10, 2) as job_hang \gset
select tests.login('agent_a1');
select tests.ok('the hanging job is claimed', (core.claim_agent_job(array['hang']) ->> 'id')::uuid = :'job_hang');
select tests.logout();
update core.agent_jobs set claimed_at = now() - interval '5 minutes' where id = :'job_hang';
select tests.login('agent_a2');
select core.agent_heartbeat('A2-PC', '1.0.0', '["ping"]', 1000);
select tests.ok('a job past its time limit goes back to the queue with a delay', (select status = 'queued' and agent_id is null and error like 'The job took too long%' and run_after > now() from core.agent_jobs where id = :'job_hang'));
select tests.logout();
update core.agent_jobs set run_after = now() where id = :'job_hang';
select tests.login('agent_a2');
select tests.ok('another agent takes it over (try 2)', (core.claim_agent_job(array['hang']) ->> 'attempts')::int = 2);
select tests.logout();
update core.agent_jobs set claimed_at = now() - interval '5 minutes' where id = :'job_hang';
select tests.login('agent_a1');
select tests.ok('timing out on the last try fails the job', core.claim_agent_job(array['hang']) is null);
select tests.logout();
select tests.ok('the job is failed for good', (select status from core.agent_jobs where id = :'job_hang') = 'failed');

-- ---------------------------------------------------------------- 23. heartbeat, config, audit
select count(*) as audit_before from core.audit_log where table_name = 'agent_status' \gset
select tests.login('agent_a1');
select tests.ok('a heartbeat is accepted', (core.agent_heartbeat('A1-PC', '1.2.3', '["ping","print.pdf"]', 5000000000) ->> 'ok') = 'true');
select tests.ok('capabilities, version and disk are recorded', (select version = '1.2.3' and capabilities ? 'print.pdf' and free_disk_bytes = 5000000000 and hostname = 'A1-PC' from core.agent_status where agent_id = :'a1'));
select tests.ok('the agent can read its settings from the database', (core.agent_config() ->> 'heartbeat_seconds')::int = 60 and (core.agent_config() ->> 'poll_seconds')::int = 30);
select tests.logout();
select tests.ok('heartbeats do not flood the audit log', (select count(*) from core.audit_log where table_name = 'agent_status') = :audit_before);
select tests.ok('the audit log records who added an agent', exists (select 1 from core.audit_log where table_name = 'agents' and action = 'insert' and actor_staff_id = tests.sid('admin') and new_values ->> 'name' = 'Front office'));
select tests.ok('the audit log records jobs', exists (select 1 from core.audit_log where table_name = 'agent_jobs' and action = 'update'));
select tests.ok('agent_jobs is in the Realtime publication', exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'core' and tablename = 'agent_jobs'));

-- ---------------------------------------------------------------- 24. ping
select tests.login('teacher_a');
select tests.throws('a teacher cannot ping an agent', format('select core.send_agent_ping(%L)', :'a1'), '42501');
select tests.logout();
select tests.login('admin');
select core.send_agent_ping(:'a1') as ping_job \gset
select tests.ok('a ping is a short job for that agent only', (select type = 'ping' and target_agent_id = :'a1' and max_attempts = 1 and timeout_seconds = 30 and requested_by = tests.sid('admin') from core.agent_jobs where id = :'ping_job'));
select tests.throws('a pending agent cannot be pinged', format('select core.send_agent_ping(%L)', :'agent_b2_name'), '22023');
select tests.logout();
select tests.login('agent_a2');
select tests.ok('another agent never receives that ping', (select count(*) from core.agent_jobs where id = :'ping_job') = 0);
select tests.logout();

-- ---------------------------------------------------------------- 25. revoking
select tests.login('teacher_a');
select tests.throws('a teacher cannot revoke an agent', format('select core.revoke_agent(%L)', :'a1'), '42501');
select tests.logout();
select core.enqueue_agent_job(:'b1', 'ping', '{"n":99}') as job_inflight \gset
select tests.login('agent_a1');
select tests.ok('the agent takes some work before it is revoked', (core.claim_agent_job(array['ping']) is not null));
select tests.logout();
select tests.login('admin');
select core.revoke_agent(:'a1');
select core.revoke_agent(:'a1');
select tests.pass('revoking twice is harmless');
select tests.ok('the agent is marked revoked', (select status = 'revoked' and revoked_at is not null and revoked_by = tests.sid('admin') from core.agents where id = :'a1'));
select tests.ok('work meant only for it is cancelled', (select status = 'cancelled' from core.agent_jobs where id = :'ping_job'));
select tests.ok('its open work goes back to the queue for the others', (select status = 'queued' and agent_id is null from core.agent_jobs where id = :'job_inflight'));
select tests.ok('the revoke is in the audit log under the admin''s name', exists (select 1 from core.audit_log where table_name = 'agents' and row_id = :'a1' and action = 'update' and actor_staff_id = tests.sid('admin') and new_values ->> 'status' = 'revoked'));
select tests.logout();
select tests.login('agent_a1');
select tests.throws('a revoked agent cannot claim', 'select core.claim_agent_job()', '42501');
select tests.throws('a revoked agent cannot send a heartbeat', 'select core.agent_heartbeat(''h'', ''1'', ''[]'', 1)', '42501');
select tests.throws('a revoked agent cannot read its config', 'select core.agent_config()', '42501');
select tests.count_is('a revoked agent sees no agents', 'select 1 from core.agents', 0);
select tests.count_is('a revoked agent sees no jobs', 'select 1 from core.agent_jobs', 0);
select tests.logout();
select tests.login('agent_a2');
select tests.ok('the colleague takes over the released work', (core.claim_agent_job(array['ping']) ->> 'id')::uuid = :'job_inflight');
select tests.logout();
select tests.as_service();
select tests.ok('a revoked agent is reported as revoked to the sign-in function', (core.agent_lookup(:'a1') ->> 'status') = 'revoked');
select tests.logout();

-- ---------------------------------------------------------------- 26. permission keys
select tests.ok('the two agent permissions exist', (select count(*) from core.permissions where key in ('core.agents.view', 'core.agents.manage')) = 2);
select tests.ok('no role except IT Admin holds them by default', not exists (select 1 from core.role_permissions rp join core.permissions p on p.id = rp.permission_id where p.key like 'core.agents.%'));
select tests.login('principal');
select tests.ok('a principal does not have them', not core.has_permission('core.agents.view', :'b1') and not core.has_permission('core.agents.manage', :'b1'));
select tests.logout();

\echo ALL RLS TESTS PASSED
rollback;
