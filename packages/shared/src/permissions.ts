/**
 * Permission keys, mirrored from the seed in supabase/migrations/0006_seed_reference_data.sql.
 * A test fails if this list and the SQL seed drift apart. Later milestones add keys here AND in a migration.
 * Pattern: <module>.<resource>.<action>   (print.manage is the one two-part key, named in the Plan, section 4.3)
 */
export const PERMISSION_KEYS = [
  'core.branches.view', 'core.branches.manage', 'core.staff.view', 'core.staff.manage', 'core.roles.manage',
  'core.permissions.grant', 'core.modules.manage', 'core.settings.manage', 'core.audit.view', 'core.storage.view',
  'core.files.read', 'core.files.upload', 'core.files.manage',
  'attendance.own.view', 'attendance.own.checkin', 'attendance.branch.view', 'attendance.record.correct',
  'attendance.rules.manage', 'attendance.shift.manage', 'attendance.holiday.manage', 'attendance.report.export',
  'attendance.device.approve', 'attendance.flags.view',
  'academics.master.view', 'academics.master.manage', 'students.profile.view', 'students.profile.create',
  'students.profile.update', 'students.profile.delete', 'students.document.upload', 'students.sensitive.view',
  'students.import.run', 'students.promotion.run',
  'exams.exam.view', 'exams.exam.manage', 'exams.paper.upload', 'exams.paper.process', 'exams.paper.approve',
  'exams.paper.view_all', 'exams.paper.print', 'exams.result.view', 'exams.result.enter', 'exams.result.unlock',
  'exams.grading.manage', 'exams.report.review', 'exams.report.issue',
  'print.manage', 'print.job.create', 'print.job.view_all', 'print.job.approve', 'print.colour.use',
  'messaging.whatsapp.manage', 'messaging.message.send', 'messaging.template.manage', 'messaging.log.view',
  'mail.mailbox.use', 'mail.mailbox.manage', 'mail.system.send',
  'letters.letter.view', 'letters.letter.create', 'letters.letter.finalise', 'letters.letter.print',
  'letters.template.manage', 'letters.letterhead.manage',
] as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[number];

export const PERMISSION_KEY_PATTERN = /^[a-z][a-z_]*(\.[a-z][a-z_]*){1,2}$/;
