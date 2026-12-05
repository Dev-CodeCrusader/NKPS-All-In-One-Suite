-- M0 / 0006: reference data every environment needs (roles, permission keys, modules, settings, branches).
-- Idempotent. Later milestones add their own permission keys in their own migrations.

insert into core.roles (key, display_name, description, scope, is_system, sort_order) values
  ('super_admin', 'IT Admin',  'Everything, in all branches. Shown everywhere as "IT Admin".', 'global', true, 10),
  ('chairman',    'Chairman',  'Read-focused access across all branches.',                      'global', true, 20),
  ('principal',   'Principal', 'Full operational access for their branch(es).',                 'branch', true, 30),
  ('teacher',     'Teacher',   'Own attendance, assigned classes and subjects, exams and results.', 'branch', true, 40),
  ('caretaker',   'Caretaker', 'Own attendance, print requests, limited assigned tasks.',       'branch', true, 50),
  ('driver',      'Driver',    'Own attendance, limited assigned tasks.',                       'branch', true, 60)
on conflict do nothing;

insert into core.permissions (key, module, description, is_sensitive) values
  -- core
  ('core.branches.view',        'core', 'See branch details', false),
  ('core.branches.manage',      'core', 'Create and edit branches, location and geofence', false),
  ('core.staff.view',           'core', 'See staff of the branch', false),
  ('core.staff.manage',         'core', 'Create staff, edit assignments and roles', false),
  ('core.roles.manage',         'core', 'Edit which permissions each role has', false),
  ('core.permissions.grant',    'core', 'Grant permissions to individual users', false),
  ('core.modules.manage',       'core', 'Switch modules on or off per branch', false),
  ('core.settings.manage',      'core', 'Edit school settings', false),
  ('core.audit.view',           'core', 'Read the audit log', false),
  ('core.storage.view',         'core', 'See file storage usage', false),
  ('core.files.read',           'core', 'Open files of the branch', false),
  ('core.files.upload',         'core', 'Upload files', false),
  ('core.files.manage',         'core', 'Delete files uploaded by others', false),
  -- attendance
  ('attendance.own.view',       'attendance', 'See own attendance', false),
  ('attendance.own.checkin',    'attendance', 'Check in and out', false),
  ('attendance.branch.view',    'attendance', 'See attendance of the branch', false),
  ('attendance.record.correct', 'attendance', 'Add or correct attendance with a reason', false),
  ('attendance.rules.manage',   'attendance', 'Edit rules, thresholds and geofence', false),
  ('attendance.shift.manage',   'attendance', 'Edit shifts', false),
  ('attendance.holiday.manage', 'attendance', 'Edit holidays', false),
  ('attendance.report.export',  'attendance', 'Export attendance reports', false),
  ('attendance.device.approve', 'attendance', 'Approve device changes', false),
  ('attendance.flags.view',     'attendance', 'See anti-cheating flags', false),
  -- academics
  ('academics.master.view',     'academics', 'See classes, sections and subjects', false),
  ('academics.master.manage',   'academics', 'Edit classes, sections, subjects and teacher assignments', false),
  ('students.profile.view',     'academics', 'See student profiles', false),
  ('students.profile.create',   'academics', 'Add students', false),
  ('students.profile.update',   'academics', 'Edit students', false),
  ('students.profile.delete',   'academics', 'Remove students', false),
  ('students.document.upload',  'academics', 'Upload student documents', false),
  ('students.sensitive.view',   'academics', 'See sensitive student information and documents', true),
  ('students.import.run',       'academics', 'Import students from Excel', false),
  ('students.promotion.run',    'academics', 'Promote students at year end', false),
  -- exams
  ('exams.exam.view',           'exams', 'See exams and schedules', false),
  ('exams.exam.manage',         'exams', 'Create and edit exams and schedules', false),
  ('exams.paper.upload',        'exams', 'Upload handwritten question papers', false),
  ('exams.paper.process',       'exams', 'Prepare final question papers (assigned user)', false),
  ('exams.paper.approve',       'exams', 'Approve final question papers', false),
  ('exams.paper.view_all',      'exams', 'See all question papers of the branch', false),
  ('exams.paper.print',         'exams', 'Send approved papers for printing', false),
  ('exams.result.view',         'exams', 'See results', false),
  ('exams.result.enter',        'exams', 'Enter marks', false),
  ('exams.result.unlock',       'exams', 'Unlock submitted results', false),
  ('exams.grading.manage',      'exams', 'Edit grading schemes', false),
  ('exams.report.review',       'exams', 'Review report cards', false),
  ('exams.report.issue',        'exams', 'Issue report cards', false),
  -- print (print.manage is the key named in the Plan, section 4.3)
  ('print.manage',              'print', 'Manage printers and the print queue', false),
  ('print.job.create',          'print', 'Create print jobs', false),
  ('print.job.view_all',        'print', 'See all print jobs of the branch', false),
  ('print.job.approve',         'print', 'Approve large print jobs', false),
  ('print.colour.use',          'print', 'Print in colour', false),
  -- messaging
  ('messaging.whatsapp.manage', 'messaging', 'Pair WhatsApp and switch it on or off', false),
  ('messaging.message.send',    'messaging', 'Send messages', false),
  ('messaging.template.manage', 'messaging', 'Edit message templates', false),
  ('messaging.log.view',        'messaging', 'See the message log', false),
  -- mail
  ('mail.mailbox.use',          'mail', 'Use the email module with own mailbox', false),
  ('mail.mailbox.manage',       'mail', 'Manage mailbox settings', false),
  ('mail.system.send',          'mail', 'Send system emails', false),
  -- letters
  ('letters.letter.view',       'letters', 'See letters', false),
  ('letters.letter.create',     'letters', 'Write letters', false),
  ('letters.letter.finalise',   'letters', 'Finalise and number letters', false),
  ('letters.letter.print',      'letters', 'Print letters', false),
  ('letters.template.manage',   'letters', 'Edit letter templates', false),
  ('letters.letterhead.manage', 'letters', 'Edit letterheads', false)
on conflict do nothing;

-- Role -> permission bundles. IT Admin holds everything implicitly (has_permission short-circuits), so no rows.
with grants (role_key, perm_key) as (
  select 'principal', unnest(array[
    'core.branches.view','core.staff.view','core.files.read','core.files.upload',
    'attendance.own.view','attendance.own.checkin','attendance.branch.view','attendance.report.export','attendance.flags.view',
    'academics.master.view','students.profile.view','students.profile.create','students.profile.update',
    'students.document.upload','students.import.run','students.promotion.run',
    'exams.exam.view','exams.exam.manage','exams.paper.view_all','exams.paper.print','exams.result.view',
    'exams.result.unlock','exams.grading.manage','exams.report.review','exams.report.issue',
    'print.job.create','print.job.view_all','print.job.approve','print.colour.use',
    'messaging.message.send','messaging.log.view','mail.mailbox.use',
    'letters.letter.view','letters.letter.create','letters.letter.finalise','letters.letter.print','letters.template.manage'])
  union all
  select 'teacher', unnest(array[
    'core.files.read','core.files.upload','attendance.own.view','attendance.own.checkin',
    'academics.master.view','students.profile.view',
    'exams.exam.view','exams.exam.manage','exams.paper.upload','exams.paper.approve','exams.paper.print',
    'exams.result.view','exams.result.enter','print.job.create','mail.mailbox.use',
    'letters.letter.view','letters.letter.create','letters.letter.print'])
  union all
  select 'caretaker', unnest(array[
    'core.files.read','core.files.upload','attendance.own.view','attendance.own.checkin','print.job.create','mail.mailbox.use'])
  union all
  select 'driver', unnest(array['core.files.read','attendance.own.view','attendance.own.checkin'])
  union all
  -- Chairman: read-only across the school (every non-core view/export key, never sensitive data).
  select 'chairman', p.key from core.permissions p
   where not p.is_sensitive and p.module <> 'core' and split_part(p.key, '.', 3) in ('view', 'view_all', 'export')
  union all
  select 'chairman', unnest(array['core.branches.view','core.staff.view','core.files.read'])
)
insert into core.role_permissions (role_id, permission_id)
select r.id, p.id from grants g
  join core.roles r on r.key = g.role_key and r.deleted_at is null
  join core.permissions p on p.key = g.perm_key and p.deleted_at is null
on conflict do nothing;

insert into core.modules (key, name, description, default_enabled, sort_order) values
  ('attendance', 'Staff Attendance', 'Automatic and manual staff attendance', true, 10),
  ('academics',  'Academics',        'Students, classes and subjects',        true, 20),
  ('exams',      'Examinations',     'Exams, question papers, results and report cards', true, 30),
  ('print',      'Print Service',    'Print queue and printers',              true, 40),
  ('messaging',  'WhatsApp',         'WhatsApp notifications',                false, 50),
  ('mail',       'Email',            'Email on the school mailboxes',         true, 60),
  ('letters',    'Letters',          'Letters with letterheads',              true, 70)
on conflict do nothing;

insert into core.notification_channels (key, name, enabled) values
  ('in_app', 'In-app bell', true), ('push', 'Push (FCM)', false),
  ('whatsapp', 'WhatsApp', false), ('email', 'Email', false)
on conflict do nothing;

insert into core.settings (key, value, value_type, group_name, description) values
  ('files.max_size_bytes',     '5242880'::jsonb,   'number', 'files', 'Largest file a user may upload, in bytes (default 5 MB).'),
  ('files.allowed_mimes',      '["image/webp","image/jpeg","image/png","application/pdf","application/vnd.openxmlformats-officedocument.wordprocessingml.document","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]'::jsonb, 'list', 'files', 'File types that may be uploaded.'),
  ('files.signed_url_seconds', '90'::jsonb,        'number', 'files', 'How long a download or upload link works (60 to 120 seconds).'),
  ('files.photo_max_px',       '512'::jsonb,       'number', 'files', 'Longest side of a stored profile photo, in pixels.'),
  ('files.thumb_px',           '96'::jsonb,        'number', 'files', 'Longest side of a photo thumbnail, in pixels.'),
  ('files.photo_quality',      '0.8'::jsonb,       'number', 'files', 'WebP quality for photos (0 to 1).'),
  ('files.scan_max_px',        '1754'::jsonb,      'number', 'files', 'Longest side of a stored scan, in pixels (about 150 dpi on A4).'),
  ('files.scan_quality',       '0.7'::jsonb,       'number', 'files', 'JPEG quality for scans (0 to 1).'),
  ('storage.hot_limit_bytes',  '10737418240'::jsonb, 'number', 'storage', 'Free R2 allowance used for the quota alerts, in bytes (10 GB).'),
  ('storage.alert_pcts',       '[70,85]'::jsonb,   'list',   'storage', 'Warning and critical levels, as percentages of the allowance.')
on conflict do nothing;

-- The two branches (coordinates left empty for IT Admin to fill in).
-- Kept in a migration, not seed.sql, because `supabase db push` does not run seed.sql.
insert into core.branches (name, code)
select v.name, v.code from (values
  ('N K PUBLIC SCHOOL, Bhubaneswar', 'B1'),
  ('N K PUBLIC SCHOOL, Daspalla',    'B2')
) as v(name, code)
where not exists (select 1 from core.branches b where lower(b.code) = lower(v.code) and b.deleted_at is null);
