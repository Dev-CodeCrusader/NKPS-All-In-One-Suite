import { useState } from 'react';
import { primaryRoleLabel } from '@nkps/shared';
import { useAccess } from '../../../access/AccessProvider';
import { useBranch } from '../../../branch/BranchProvider';
import { friendlyError } from '../../../lib/errors';
import { Button, Card, Notice, PageHeader } from '../../../ui';
import { sendTestNotification } from '../api';
import { StorageCard } from '../components/StorageCard';

export function DashboardPage() {
  const { access, can } = useAccess();
  const { branches, activeBranchId } = useBranch();
  const [state, setState] = useState<{ kind: 'idle' | 'busy' | 'ok' | 'error'; text?: string }>({
    kind: 'idle',
  });
  if (!access) return null;
  const branch = branches.find((b) => b.id === activeBranchId);

  async function test() {
    setState({ kind: 'busy' });
    try {
      await sendTestNotification();
      setState({ kind: 'ok', text: 'Sent. The bell at the top should show it within a moment.' });
    } catch (e) {
      setState({ kind: 'error', text: friendlyError(e) });
    }
  }

  return (
    <>
      <PageHeader
        title={`Hello, ${access.staff.full_name}`}
        subtitle={`${primaryRoleLabel(access)} · ${branch ? branch.name : 'All branches'}`}
      />
      <div className="grid gap-4 md:grid-cols-2">
        {can('core.storage.view') && <StorageCard />}
        {access.is_it_admin && (
          <Card>
            <h2 className="mb-1 font-semibold">Notifications check</h2>
            <p className="mb-3 text-sm text-slate-600">
              Sends a test notification to yourself to prove live delivery works.
            </p>
            {state.text && (
              <div className="mb-3">
                <Notice kind={state.kind === 'error' ? 'error' : 'success'}>{state.text}</Notice>
              </div>
            )}
            <Button onClick={() => void test()} loading={state.kind === 'busy'}>
              Send test notification
            </Button>
          </Card>
        )}
        <Card>
          <h2 className="mb-1 font-semibold">Your access</h2>
          <ul className="space-y-1 text-sm text-slate-700">
            {access.roles.map((r) => (
              <li key={`${r.branch_id}-${r.role_key}`}>
                {r.display_name} at {access.branches.find((b) => b.id === r.branch_id)?.name ?? 'a branch'}
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
