import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Branch } from '@nkps/shared';
import { RequirePermission } from '../../../access/RequirePermission';
import { useAccess } from '../../../access/AccessProvider';
import { friendlyError } from '../../../lib/errors';
import { Button, DataState, Field, Modal, Notice, PageHeader, Table, inputCls, td, th } from '../../../ui';
import { listBranches, saveBranch, type BranchInput } from '../api';

type Form = {
  name: string;
  code: string;
  address: string;
  timezone: string;
  latitude: string;
  longitude: string;
  radius: string;
};
const empty: Form = {
  name: '',
  code: '',
  address: '',
  timezone: 'Asia/Kolkata',
  latitude: '',
  longitude: '',
  radius: '',
};
const num = (s: string) => (s.trim() === '' ? null : Number(s));

export function toBranchInput(f: Form): BranchInput | string {
  if (!f.name.trim()) return 'Enter the branch name.';
  if (!/^[A-Za-z0-9_-]{1,20}$/.test(f.code.trim()))
    return 'The code can use letters, numbers, - and _ (up to 20).';
  const lat = num(f.latitude),
    lng = num(f.longitude),
    r = num(f.radius);
  if (lat !== null && (Number.isNaN(lat) || lat < -90 || lat > 90))
    return 'Latitude must be between -90 and 90.';
  if (lng !== null && (Number.isNaN(lng) || lng < -180 || lng > 180))
    return 'Longitude must be between -180 and 180.';
  if (r !== null && (!Number.isInteger(r) || r < 10 || r > 5000))
    return 'The geofence radius must be a whole number from 10 to 5000 metres.';
  if ((lat === null) !== (lng === null)) return 'Enter both latitude and longitude, or neither.';
  return {
    name: f.name.trim(),
    code: f.code.trim(),
    address: f.address.trim() || null,
    timezone: f.timezone.trim() || 'Asia/Kolkata',
    latitude: lat,
    longitude: lng,
    geofence_radius_m: r,
  };
}

function BranchForm({ branch, onClose }: { branch: Branch | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<Form>(
    branch
      ? {
          name: branch.name,
          code: branch.code,
          address: branch.address ?? '',
          timezone: branch.timezone,
          latitude: branch.latitude?.toString() ?? '',
          longitude: branch.longitude?.toString() ?? '',
          radius: branch.geofence_radius_m?.toString() ?? '',
        }
      : empty,
  );
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (input: BranchInput) => saveBranch(branch?.id ?? null, input),
    onSuccess: async () => {
      await qc.invalidateQueries();
      onClose();
    },
    onError: (e) => setError(friendlyError(e)),
  });
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  function submit(e: FormEvent) {
    e.preventDefault();
    const input = toBranchInput(f);
    if (typeof input === 'string') {
      setError(input);
      return;
    }
    setError(null);
    save.mutate(input);
  }
  return (
    <Modal title={branch ? 'Edit branch' : 'Add branch'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {error && <Notice kind="error">{error}</Notice>}
        <Field label="Branch name">
          <input className={inputCls} value={f.name} onChange={set('name')} required />
        </Field>
        <Field label="Short code" hint="Used in letter numbers, for example B1.">
          <input className={inputCls} value={f.code} onChange={set('code')} required />
        </Field>
        <Field label="Address">
          <textarea className={inputCls} rows={2} value={f.address} onChange={set('address')} />
        </Field>
        <Field label="Time zone">
          <input className={inputCls} value={f.timezone} onChange={set('timezone')} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Latitude">
            <input className={inputCls} inputMode="decimal" value={f.latitude} onChange={set('latitude')} />
          </Field>
          <Field label="Longitude">
            <input className={inputCls} inputMode="decimal" value={f.longitude} onChange={set('longitude')} />
          </Field>
        </div>
        <Field
          label="Geofence radius (metres)"
          hint="How close staff must be to check in. Used by attendance."
        >
          <input className={inputCls} inputMode="numeric" value={f.radius} onChange={set('radius')} />
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function BranchesPage() {
  const { can } = useAccess();
  const q = useQuery({ queryKey: ['branches'], queryFn: listBranches });
  const [editing, setEditing] = useState<Branch | 'new' | null>(null);
  const manage = can('core.branches.manage');
  return (
    <RequirePermission permission="core.branches.view">
      <PageHeader
        title="Branches"
        subtitle="Each branch has its own staff, students, settings and records."
        actions={manage && <Button onClick={() => setEditing('new')}>Add branch</Button>}
      />
      <DataState
        isLoading={q.isLoading}
        error={q.error}
        isEmpty={q.data?.length === 0}
        emptyText="No branches yet."
        onRetry={() => void q.refetch()}
      >
        <Table>
          <thead>
            <tr>
              <th className={th}>Branch</th>
              <th className={th}>Code</th>
              <th className={th}>Time zone</th>
              <th className={th}>Location</th>
              <th className={th}>Geofence</th>
              {manage && <th className={th} />}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {q.data?.map((b) => (
              <tr key={b.id}>
                <td className={`${td} font-semibold`}>{b.name}</td>
                <td className={td}>{b.code}</td>
                <td className={td}>{b.timezone}</td>
                <td className={td}>
                  {b.latitude !== null && b.longitude !== null ? (
                    `${b.latitude}, ${b.longitude}`
                  ) : (
                    <span className="text-slate-400">Not set</span>
                  )}
                </td>
                <td className={td}>
                  {b.geofence_radius_m ? (
                    `${b.geofence_radius_m} m`
                  ) : (
                    <span className="text-slate-400">Not set</span>
                  )}
                </td>
                {manage && (
                  <td className={td}>
                    <Button variant="secondary" onClick={() => setEditing(b)}>
                      Edit
                    </Button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </Table>
      </DataState>
      {editing && <BranchForm branch={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </RequirePermission>
  );
}
