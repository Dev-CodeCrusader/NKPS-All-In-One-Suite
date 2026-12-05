/** Role keys as stored in core.roles. The Super Admin is displayed everywhere as "IT Admin". */
export const ROLE_KEYS = ['super_admin', 'chairman', 'principal', 'teacher', 'caretaker', 'driver'] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

const LABELS: Record<RoleKey, string> = {
  super_admin: 'IT Admin',
  chairman: 'Chairman',
  principal: 'Principal',
  teacher: 'Teacher',
  caretaker: 'Caretaker',
  driver: 'Driver',
};

/** The label to show people. Unknown (custom) roles fall back to the name the database gave them. */
export function roleLabel(key: string, fallback?: string): string {
  if (key === 'super_admin') return 'IT Admin';
  return (LABELS as Record<string, string>)[key] ?? fallback ?? key;
}
