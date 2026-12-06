import { Fragment, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { roleLabel } from '@nkps/shared';
import { RequirePermission } from '../../../access/RequirePermission';
import { useAccess } from '../../../access/AccessProvider';
import { friendlyError } from '../../../lib/errors';
import { Badge, DataState, Field, Notice, PageHeader, inputCls, th } from '../../../ui';
import { listPermissions, listRolePermissions, listRoles, setRolePermission } from '../api';

export function RolesPage() {
  const qc = useQueryClient();
  const { can } = useAccess();
  const roles = useQuery({ queryKey: ['roles'], queryFn: listRoles });
  const perms = useQuery({ queryKey: ['permissions'], queryFn: listPermissions });
  const links = useQuery({ queryKey: ['role-permissions'], queryFn: listRolePermissions });
  const [error, setError] = useState<string | null>(null);
  const manage = can('core.roles.manage');
  const [mobileRoleId, setMobileRoleId] = useState('');

  const toggle = useMutation({
    mutationFn: (v: { roleId: string; permissionId: string; on: boolean; existingId?: string }) =>
      setRolePermission(v.roleId, v.permissionId, v.on, v.existingId),
    onSuccess: async () => {
      setError(null);
      await qc.invalidateQueries({ queryKey: ['role-permissions'] });
      await qc.invalidateQueries({ queryKey: ['access'] });
    },
    onError: (e) => setError(friendlyError(e)),
  });

  const linkOf = new Map((links.data ?? []).map((l) => [`${l.role_id}:${l.permission_id}`, l.id]));
  const modules = [...new Set((perms.data ?? []).map((p) => p.module))];
  const selected =
    roles.data?.find((r) => r.id === mobileRoleId) ??
    roles.data?.find((r) => r.key === 'teacher') ??
    roles.data?.[0];
  const isLoading = roles.isLoading || perms.isLoading || links.isLoading;
  const err = roles.error ?? perms.error ?? links.error;

  return (
    <RequirePermission permission="core.roles.manage">
      <PageHeader
        title="Roles and permissions"
        subtitle="Choose what each role can do. IT Admin can always do everything. Changes apply the next time a person opens the app."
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
          void roles.refetch();
          void perms.refetch();
          void links.refetch();
        }}
      >
        {/* Phone: one role at a time. The full matrix needs a wide screen. */}
        {selected && (
          <div className="space-y-4 md:hidden">
            <Field label="Role">
              <select
                className={inputCls}
                value={selected.id}
                onChange={(e) => setMobileRoleId(e.target.value)}
              >
                {roles.data?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {roleLabel(r.key, r.display_name)}
                  </option>
                ))}
              </select>
            </Field>
            {selected.key === 'super_admin' && (
              <Notice kind="info">
                IT Admin can always do everything, so there is nothing to change here.
              </Notice>
            )}
            {modules.map((m) => (
              <section key={m} className="rounded-lg border border-slate-200 bg-white">
                <h3 className="rounded-t-lg bg-slate-100 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-slate-600">
                  {m}
                </h3>
                <ul className="divide-y divide-slate-100">
                  {perms.data
                    ?.filter((p) => p.module === m)
                    .map((p) => {
                      const existing = linkOf.get(`${selected.id}:${p.id}`);
                      const locked = selected.key === 'super_admin';
                      return (
                        <li key={p.id}>
                          <label className="flex items-start gap-3 px-3 py-2.5">
                            <input
                              type="checkbox"
                              className="mt-1 h-5 w-5 shrink-0"
                              checked={locked || !!existing}
                              disabled={
                                locked ||
                                !manage ||
                                (toggle.isPending && toggle.variables?.permissionId === p.id)
                              }
                              onChange={(e) =>
                                toggle.mutate({
                                  roleId: selected.id,
                                  permissionId: p.id,
                                  on: e.target.checked,
                                  existingId: existing,
                                })
                              }
                            />
                            <span className="min-w-0">
                              <span className="break-all font-mono text-xs">{p.key}</span>{' '}
                              {p.is_sensitive && <Badge tone="amber">Sensitive</Badge>}
                              {p.description && (
                                <span className="block text-xs text-slate-500">{p.description}</span>
                              )}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                </ul>
              </section>
            ))}
          </div>
        )}
        <div
          className="hidden overflow-auto rounded-lg border border-slate-200 bg-white md:block"
          style={{ maxHeight: '70vh' }}
        >
          <table className="min-w-full text-sm">
            <thead className="sticky top-0 z-10">
              <tr>
                <th className={`${th} sticky left-0 z-20 min-w-[16rem]`}>Permission</th>
                {roles.data?.map((r) => (
                  <th key={r.id} className={`${th} text-center`}>
                    {roleLabel(r.key, r.display_name)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {modules.map((m) => (
                <Fragment key={m}>
                  <tr>
                    <td
                      colSpan={(roles.data?.length ?? 0) + 1}
                      className="bg-slate-100 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-slate-600"
                    >
                      {m}
                    </td>
                  </tr>
                  {perms.data
                    ?.filter((p) => p.module === m)
                    .map((p) => (
                      <tr key={p.id} className="border-t border-slate-100">
                        <td className="sticky left-0 bg-white px-3 py-2">
                          <span className="font-mono text-xs">{p.key}</span>{' '}
                          {p.is_sensitive && <Badge tone="amber">Sensitive</Badge>}
                          {p.description && (
                            <span className="block text-xs text-slate-500">{p.description}</span>
                          )}
                        </td>
                        {roles.data?.map((r) => {
                          const existing = linkOf.get(`${r.id}:${p.id}`);
                          const locked = r.key === 'super_admin';
                          const busy =
                            toggle.isPending &&
                            toggle.variables?.roleId === r.id &&
                            toggle.variables?.permissionId === p.id;
                          return (
                            <td key={r.id} className="px-3 py-2 text-center">
                              <input
                                type="checkbox"
                                className="h-5 w-5"
                                aria-label={`${roleLabel(r.key, r.display_name)}: ${p.key}`}
                                checked={locked || !!existing}
                                disabled={locked || !manage || busy}
                                onChange={(e) =>
                                  toggle.mutate({
                                    roleId: r.id,
                                    permissionId: p.id,
                                    on: e.target.checked,
                                    existingId: existing,
                                  })
                                }
                              />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </DataState>
    </RequirePermission>
  );
}
