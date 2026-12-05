-- Fixed people for the integration tests (loaded after the migrations, on a throwaway database only).
do $$
declare
  b1 uuid; b2 uuid;
begin
  select id into b1 from core.branches where code = 'B1';
  select id into b2 from core.branches where code = 'B2';
  insert into core.roles (key, display_name, scope, sort_order) values ('visitor', 'Visitor', 'branch', 900) on conflict do nothing;

  insert into auth.users (id, email) values
    ('00000000-0000-4000-8000-000000000001', 'admin@test.nkps'),
    ('00000000-0000-4000-8000-000000000002', 'both@test.nkps'),
    ('00000000-0000-4000-8000-000000000003', 'teacher.a@test.nkps'),
    ('00000000-0000-4000-8000-000000000004', 'teacher.b@test.nkps'),
    ('00000000-0000-4000-8000-000000000005', 'visitor@test.nkps');

  perform core.bootstrap_it_admin('00000000-0000-4000-8000-000000000001', 'admin@test.nkps', 'IT Admin Person');

  insert into core.staff (user_id, full_name, email, must_change_password) values
    ('00000000-0000-4000-8000-000000000002', 'ସୁମିତ୍ରା Both Branches', 'both@test.nkps', false),
    ('00000000-0000-4000-8000-000000000003', 'Teacher A', 'teacher.a@test.nkps', false),
    ('00000000-0000-4000-8000-000000000004', 'Teacher B', 'teacher.b@test.nkps', false),
    ('00000000-0000-4000-8000-000000000005', 'Visitor', 'visitor@test.nkps', false);

  insert into core.staff_branch_assignments (staff_id, branch_id, role_id)
  select s.id, x.branch, r.id from core.staff s
  join (values ('both@test.nkps', b1, 'teacher'), ('both@test.nkps', b2, 'teacher'), ('teacher.a@test.nkps', b1, 'teacher'),
               ('teacher.b@test.nkps', b2, 'teacher'), ('visitor@test.nkps', b1, 'visitor')) as x(email, branch, role) on x.email = s.email
  join core.roles r on r.key = x.role;
end $$;
