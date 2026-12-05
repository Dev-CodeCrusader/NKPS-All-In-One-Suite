/** Module keys as seeded in core.modules. Later modules add their own key in a migration. */
export const MODULE_KEYS = [
  'attendance',
  'academics',
  'exams',
  'print',
  'messaging',
  'mail',
  'letters',
] as const;
export type ModuleKey = (typeof MODULE_KEYS)[number];
