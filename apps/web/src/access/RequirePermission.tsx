import type { ReactNode } from 'react';
import { useBranch } from '../branch/BranchProvider';
import { Notice } from '../ui';
import { useAccess } from './AccessProvider';

/** Friendly "no access" screen for a page. UI only: the database refuses the data anyway. */
export function RequirePermission({ permission, children }: { permission: string; children: ReactNode }) {
  const { can } = useAccess();
  const { activeBranchId } = useBranch();
  if (!can(permission, activeBranchId)) {
    return (
      <Notice kind="warning">
        You don’t have access to this page{activeBranchId ? ' for this branch' : ''}. If you need it, ask IT
        Admin.
      </Notice>
    );
  }
  return <>{children}</>;
}
