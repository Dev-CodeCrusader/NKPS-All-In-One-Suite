import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { roleLabel } from '@nkps/shared';
import { RequirePermission } from '../../../access/RequirePermission';
import { useAccess } from '../../../access/AccessProvider';
import { Badge, Button, DataState, PageHeader, Table, inputCls, td, th } from '../../../ui';
import { listBranches, listRoles, listStaff, type StaffWithAssignments } from '../api';
import { CreateStaffModal, EditStaffModal } from '../components/StaffModals';

export function StaffPage() {
  const { can } = useAccess();
  const staff = useQuery({ queryKey: ['staff'], queryFn: listStaff });
  const branches = useQuery({ queryKey: ['branches'], queryFn: listBranches });
  const roles = useQuery({ queryKey: ['roles'], queryFn: listRoles });
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<StaffWithAssignments | null>(null);
  const manage = can('core.staff.manage');

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (staff.data ?? []).filter(
      (s) =>
        !term ||
        s.full_name.toLowerCase().includes(term) ||
        s.email.toLowerCase().includes(term) ||
        (s.employee_code ?? '').toLowerCase().includes(term),
    );
  }, [staff.data, search]);

  const isLoading = staff.isLoading || branches.isLoading || roles.isLoading;
  const error = staff.error ?? branches.error ?? roles.error;
  const today = new Date().toISOString().slice(0, 10);
  const label = (a: StaffWithAssignments['staff_branch_assignments'][number]) => {
    const role = roles.data?.find((r) => r.id === a.role_id);
    const branch = branches.data?.find((b) => b.id === a.branch_id);
    const ended = a.active_to !== null && a.active_to < today;
    return (
      <span key={a.id} className={`mr-1 inline-block ${ended ? 'opacity-50' : ''}`}>
        <Badge tone={role?.key === 'super_admin' ? 'blue' : 'slate'}>
          {role ? roleLabel(role.key, role.display_name) : 'Role'} · {branch?.code ?? '?'}
          {ended ? ' (ended)' : ''}
        </Badge>
      </span>
    );
  };

  return (
    <RequirePermission permission="core.staff.view">
      <PageHeader
        title="Staff"
        subtitle="Everyone who works at the school, with their roles in each branch."
        actions={manage && <Button onClick={() => setCreating(true)}>Add staff</Button>}
      />
      <div className="mb-3 max-w-sm">
        <input
          className={inputCls}
          type="search"
          placeholder="Search name, email or code"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search staff"
        />
      </div>
      <DataState
        isLoading={isLoading}
        error={error}
        isEmpty={rows.length === 0}
        emptyText={search ? 'No staff match your search.' : 'No staff yet.'}
        onRetry={() => {
          void staff.refetch();
          void branches.refetch();
          void roles.refetch();
        }}
      >
        <Table>
          <thead>
            <tr>
              <th className={th}>Name</th>
              <th className={th}>Email</th>
              <th className={th}>Roles</th>
              <th className={th}>Status</th>
              {manage && <th className={th} />}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((s) => (
              <tr key={s.id}>
                <td className={td}>
                  <span className="font-semibold">{s.full_name}</span>
                  {s.employee_code && <span className="block text-xs text-slate-500">{s.employee_code}</span>}
                </td>
                <td className={td}>{s.email}</td>
                <td className={td}>{s.staff_branch_assignments.map(label)}</td>
                <td className={td}>
                  {s.active ? <Badge tone="green">Active</Badge> : <Badge tone="red">Inactive</Badge>}
                  {s.must_change_password && (
                    <span className="ml-1">
                      <Badge tone="amber">Temporary password</Badge>
                    </span>
                  )}
                </td>
                {manage && (
                  <td className={td}>
                    <Button variant="secondary" onClick={() => setEditing(s)}>
                      Edit
                    </Button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </Table>
      </DataState>
      {creating && (
        <CreateStaffModal
          branches={branches.data ?? []}
          roles={roles.data ?? []}
          onClose={() => setCreating(false)}
        />
      )}
      {editing && (
        <EditStaffModal
          staff={editing}
          branches={branches.data ?? []}
          roles={roles.data ?? []}
          onClose={() => setEditing(null)}
        />
      )}
    </RequirePermission>
  );
}
