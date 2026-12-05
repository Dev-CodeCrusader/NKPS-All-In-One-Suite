import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RequirePermission } from '../../../access/RequirePermission';
import { friendlyError } from '../../../lib/errors';
import { Badge, DataState, Notice, PageHeader, Table, td, th } from '../../../ui';
import { listBranchModules, listBranches, listModules, setBranchModule } from '../api';

export function ModulesPage() {
  const qc = useQueryClient();
  const modules = useQuery({ queryKey: ['modules'], queryFn: listModules });
  const branches = useQuery({ queryKey: ['branches'], queryFn: listBranches });
  const links = useQuery({ queryKey: ['branch-modules'], queryFn: listBranchModules });
  const [error, setError] = useState<string | null>(null);
  const toggle = useMutation({
    mutationFn: (v: { id: string; enabled: boolean }) => setBranchModule(v.id, v.enabled),
    onSuccess: async () => {
      setError(null);
      await qc.invalidateQueries({ queryKey: ['branch-modules'] });
      await qc.invalidateQueries({ queryKey: ['enabled-modules'] });
    },
    onError: (e) => setError(friendlyError(e)),
  });
  const isLoading = modules.isLoading || branches.isLoading || links.isLoading;
  const err = modules.error ?? branches.error ?? links.error;

  return (
    <RequirePermission permission="core.modules.manage">
      <PageHeader
        title="Modules"
        subtitle="Switch a module on or off for each branch. Switching off hides it from the menu; nothing is deleted."
      />
      {error && (
        <div className="mb-3">
          <Notice kind="error">{error}</Notice>
        </div>
      )}
      <DataState
        isLoading={isLoading}
        error={err}
        onRetry={() => {
          void modules.refetch();
          void branches.refetch();
          void links.refetch();
        }}
      >
        <Table>
          <thead>
            <tr>
              <th className={th}>Module</th>
              {branches.data?.map((b) => (
                <th key={b.id} className={`${th} text-center`}>
                  {b.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            <tr>
              <td className={td}>
                <span className="font-semibold">Core</span>
                <span className="block text-xs text-slate-500">Branches, staff, roles, settings, audit</span>
              </td>
              {branches.data?.map((b) => (
                <td key={b.id} className={`${td} text-center`}>
                  <Badge tone="green">Always on</Badge>
                </td>
              ))}
            </tr>
            {modules.data?.map((m) => (
              <tr key={m.id}>
                <td className={td}>
                  <span className="font-semibold">{m.name}</span>
                  {m.description && <span className="block text-xs text-slate-500">{m.description}</span>}
                </td>
                {branches.data?.map((b) => {
                  const link = links.data?.find((l) => l.module_id === m.id && l.branch_id === b.id);
                  return (
                    <td key={b.id} className={`${td} text-center`}>
                      {link ? (
                        <input
                          type="checkbox"
                          className="h-5 w-5"
                          aria-label={`${m.name} at ${b.name}`}
                          checked={link.enabled}
                          disabled={toggle.isPending && toggle.variables?.id === link.id}
                          onChange={(e) => toggle.mutate({ id: link.id, enabled: e.target.checked })}
                        />
                      ) : (
                        <span className="text-slate-400">–</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </Table>
      </DataState>
    </RequirePermission>
  );
}
