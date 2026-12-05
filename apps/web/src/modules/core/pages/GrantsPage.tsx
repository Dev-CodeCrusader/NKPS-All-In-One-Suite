import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RequirePermission } from '../../../access/RequirePermission';
import { friendlyError } from '../../../lib/errors';
import { formatDateTime, zonedInputToIso } from '../../../lib/format';
import {
  Badge,
  Button,
  Card,
  DataState,
  Field,
  Notice,
  PageHeader,
  Table,
  inputCls,
  td,
  th,
} from '../../../ui';
import { addGrant, listBranches, listGrants, listPermissions, listStaff, revokeGrant } from '../api';

export function GrantsPage() {
  const qc = useQueryClient();
  const staff = useQuery({ queryKey: ['staff'], queryFn: listStaff });
  const perms = useQuery({ queryKey: ['permissions'], queryFn: listPermissions });
  const branches = useQuery({ queryKey: ['branches'], queryFn: listBranches });
  const [staffId, setStaffId] = useState('');
  const grants = useQuery({
    queryKey: ['grants', staffId],
    queryFn: () => listGrants(staffId),
    enabled: !!staffId,
  });
  const [permissionId, setPermissionId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [expires, setExpires] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  const person = staff.data?.find((s) => s.id === staffId);
  const personBranches = useMemo(
    () =>
      (branches.data ?? []).filter((b) => person?.staff_branch_assignments.some((a) => a.branch_id === b.id)),
    [branches.data, person],
  );
  const zone = branches.data?.find((b) => b.id === branchId)?.timezone ?? personBranches[0]?.timezone;
  const modules = [...new Set((perms.data ?? []).map((p) => p.module))];
  const name = (id: string | null) => staff.data?.find((s) => s.id === id)?.full_name ?? 'IT Admin';

  const refresh = () => qc.invalidateQueries({ queryKey: ['grants', staffId] });
  const add = useMutation({
    mutationFn: () =>
      addGrant({
        staff_id: staffId,
        permission_id: permissionId,
        branch_id: branchId || null,
        expires_at: expires ? zonedInputToIso(expires, zone) : null,
        reason: reason.trim(),
      }),
    onSuccess: async () => {
      setError(null);
      setPermissionId('');
      setReason('');
      setExpires('');
      await refresh();
      await qc.invalidateQueries({ queryKey: ['access'] });
    },
    onError: (e) => setError(friendlyError(e)),
  });
  const revoke = useMutation({
    mutationFn: revokeGrant,
    onSuccess: refresh,
    onError: (e) => setError(friendlyError(e)),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!reason.trim()) {
      setError('Write a short reason so the record is clear later.');
      return;
    }
    add.mutate();
  }

  return (
    <RequirePermission permission="core.permissions.grant">
      <PageHeader
        title="Per-user permissions"
        subtitle="Give one person an extra permission, for a limited time if you like, without changing their whole role."
      />
      <DataState
        isLoading={staff.isLoading || perms.isLoading || branches.isLoading}
        error={staff.error ?? perms.error ?? branches.error}
        onRetry={() => void staff.refetch()}
      >
        <div className="space-y-4">
          <Card>
            <Field label="Person">
              <select
                className={inputCls}
                value={staffId}
                onChange={(e) => {
                  setStaffId(e.target.value);
                  setBranchId('');
                  setError(null);
                }}
              >
                <option value="">Choose a person…</option>
                {staff.data?.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.full_name}
                  </option>
                ))}
              </select>
            </Field>
          </Card>
          {staffId && (
            <>
              <Card>
                <h2 className="mb-3 font-semibold">Give a permission</h2>
                <form onSubmit={submit} className="space-y-3">
                  {error && <Notice kind="error">{error}</Notice>}
                  <div className="grid gap-3 md:grid-cols-2">
                    <Field label="Permission">
                      <select
                        className={inputCls}
                        value={permissionId}
                        onChange={(e) => setPermissionId(e.target.value)}
                        required
                      >
                        <option value="">Choose…</option>
                        {modules.map((m) => (
                          <optgroup key={m} label={m}>
                            {perms.data
                              ?.filter((p) => p.module === m)
                              .map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.key}
                                  {p.is_sensitive ? ' (sensitive)' : ''}
                                </option>
                              ))}
                          </optgroup>
                        ))}
                      </select>
                    </Field>
                    <Field label="Where">
                      <select
                        className={inputCls}
                        value={branchId}
                        onChange={(e) => setBranchId(e.target.value)}
                      >
                        <option value="">All of their branches</option>
                        {personBranches.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field
                      label="Ends on (optional)"
                      hint="Leave empty for no end. Time is in the branch’s time zone (India time by default)."
                    >
                      <input
                        className={inputCls}
                        type="datetime-local"
                        value={expires}
                        onChange={(e) => setExpires(e.target.value)}
                      />
                    </Field>
                    <Field label="Reason">
                      <input
                        className={inputCls}
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        required
                      />
                    </Field>
                  </div>
                  <Button type="submit" loading={add.isPending}>
                    Give permission
                  </Button>
                </form>
              </Card>
              <DataState
                isLoading={grants.isLoading}
                error={grants.error}
                isEmpty={grants.data?.length === 0}
                emptyText="This person has no extra permissions."
                onRetry={() => void grants.refetch()}
              >
                <Table>
                  <thead>
                    <tr>
                      <th className={th}>Permission</th>
                      <th className={th}>Where</th>
                      <th className={th}>Ends</th>
                      <th className={th}>Given by</th>
                      <th className={th}>Reason</th>
                      <th className={th} />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {grants.data
                      ?.filter((g) => !g.deleted_at)
                      .map((g) => {
                        const expired = g.expires_at !== null && new Date(g.expires_at) < new Date();
                        return (
                          <tr key={g.id}>
                            <td className={`${td} font-mono text-xs`}>
                              {perms.data?.find((p) => p.id === g.permission_id)?.key}
                            </td>
                            <td className={td}>
                              {g.branch_id
                                ? branches.data?.find((b) => b.id === g.branch_id)?.name
                                : 'All their branches'}
                            </td>
                            <td className={td}>
                              {g.expires_at ? (
                                <>
                                  {formatDateTime(
                                    g.expires_at,
                                    g.branch_id
                                      ? branches.data?.find((b) => b.id === g.branch_id)?.timezone
                                      : personBranches[0]?.timezone,
                                  )}{' '}
                                  {expired && <Badge tone="red">Expired</Badge>}
                                </>
                              ) : (
                                'No end'
                              )}
                            </td>
                            <td className={td}>{name(g.granted_by)}</td>
                            <td className={td}>{g.reason}</td>
                            <td className={td}>
                              <Button
                                variant="secondary"
                                onClick={() => revoke.mutate(g.id)}
                                loading={revoke.isPending && revoke.variables === g.id}
                              >
                                Remove
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </Table>
              </DataState>
            </>
          )}
        </div>
      </DataState>
    </RequirePermission>
  );
}
