import type { MyAccess } from './types';
import { roleLabel } from './roles';

/** UI-only permission check. `branchId` null means "in at least one branch". Never a security boundary. */
export function can(
  access: MyAccess | null | undefined,
  key: string,
  branchId: string | null = null,
): boolean {
  if (!access) return false;
  if (branchId) return access.permissions[branchId]?.includes(key) ?? false;
  return Object.values(access.permissions).some((keys) => keys.includes(key));
}

/** The label for the person's main role, e.g. "IT Admin". IT Admin wins, then Chairman, then the first role. */
export function primaryRoleLabel(access: MyAccess | null | undefined): string {
  if (!access) return '';
  const order = ['super_admin', 'chairman', 'principal', 'teacher', 'caretaker', 'driver'];
  const sorted = [...access.roles].sort((a, b) => order.indexOf(a.role_key) - order.indexOf(b.role_key));
  const first = sorted[0];
  return first ? roleLabel(first.role_key, first.display_name) : '';
}
