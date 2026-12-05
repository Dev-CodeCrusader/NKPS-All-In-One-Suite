import { roleLabel } from '@nkps/shared';
import { Badge } from '../ui';

/** Shows a role the way people know it: super_admin always reads "IT Admin". */
export function RoleBadge({ roleKey, displayName }: { roleKey: string; displayName?: string }) {
  return <Badge tone={roleKey === 'super_admin' ? 'blue' : 'slate'}>{roleLabel(roleKey, displayName)}</Badge>;
}
