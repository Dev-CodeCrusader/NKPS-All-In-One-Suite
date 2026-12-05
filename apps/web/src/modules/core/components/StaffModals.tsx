import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { roleLabel, type Branch, type Role } from '@nkps/shared';
import { friendlyError } from '../../../lib/errors';
import { Badge, Button, Field, Modal, Notice, inputCls } from '../../../ui';
import {
  addAssignment,
  createStaff,
  endAssignment,
  removeAssignment,
  updateStaff,
  type CreateStaffInput,
  type StaffWithAssignments,
} from '../api';

type Row = { branch_id: string; role_key: string; designation: string };

function RoleBranchSelects({
  row,
  onChange,
  branches,
  roles,
}: {
  row: Row;
  onChange: (r: Row) => void;
  branches: Branch[];
  roles: Role[];
}) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
      <select
        aria-label="Branch"
        className={inputCls}
        value={row.branch_id}
        onChange={(e) => onChange({ ...row, branch_id: e.target.value })}
      >
        {branches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </select>
      <select
        aria-label="Role"
        className={inputCls}
        value={row.role_key}
        onChange={(e) => onChange({ ...row, role_key: e.target.value })}
      >
        {roles.map((r) => (
          <option key={r.id} value={r.key}>
            {roleLabel(r.key, r.display_name)}
          </option>
        ))}
      </select>
      <input
        aria-label="Designation"
        className={inputCls}
        placeholder="Designation (optional)"
        value={row.designation}
        onChange={(e) => onChange({ ...row, designation: e.target.value })}
      />
    </div>
  );
}

export function CreateStaffModal({
  branches,
  roles,
  onClose,
}: {
  branches: Branch[];
  roles: Role[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [rows, setRows] = useState<Row[]>([
    { branch_id: branches[0]?.id ?? '', role_key: 'teacher', designation: '' },
  ]);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const create = useMutation({
    mutationFn: (input: CreateStaffInput) => createStaff(input),
    onSuccess: async (res, input) => {
      setCreated({ email: input.email, password: res.temp_password });
      await qc.invalidateQueries({ queryKey: ['staff'] });
    },
    onError: (e) => setError(friendlyError(e)),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    create.mutate({
      email: email.trim(),
      full_name: name.trim(),
      phone: phone.trim() || undefined,
      employee_code: code.trim() || undefined,
      assignments: rows.map((r) => ({
        branch_id: r.branch_id,
        role_key: r.role_key,
        designation: r.designation.trim() || undefined,
      })),
    });
  }

  if (created) {
    return (
      <Modal title="Staff member created" onClose={onClose}>
        <div className="space-y-3">
          <Notice kind="warning">
            Write this password down or copy it now. It is shown only once. They must choose their own
            password when they first sign in.
          </Notice>
          <dl className="space-y-2 rounded-md bg-slate-50 p-3 text-sm">
            <div>
              <dt className="text-slate-500">Email</dt>
              <dd className="font-semibold">{created.email}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Temporary password</dt>
              <dd className="select-all break-all font-mono text-base font-semibold">{created.password}</dd>
            </div>
          </dl>
          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                void navigator.clipboard?.writeText(created.password).then(() => setCopied(true));
              }}
            >
              {copied ? 'Copied' : 'Copy password'}
            </Button>
            <Button onClick={onClose}>Done</Button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Add staff" onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-3">
        {error && <Notice kind="error">{error}</Notice>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Full name">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} required />
          </Field>
          <Field label="Email (used to sign in)">
            <input
              className={inputCls}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </Field>
          <Field label="Phone">
            <input
              className={inputCls}
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </Field>
          <Field label="Employee code">
            <input className={inputCls} value={code} onChange={(e) => setCode(e.target.value)} />
          </Field>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold text-slate-700">Branch and role</legend>
          {rows.map((row, i) => (
            <div key={i} className="flex items-start gap-2">
              <div className="flex-1">
                <RoleBranchSelects
                  row={row}
                  branches={branches}
                  roles={roles}
                  onChange={(r) => setRows(rows.map((x, j) => (j === i ? r : x)))}
                />
              </div>
              {rows.length > 1 && (
                <Button
                  variant="secondary"
                  aria-label="Remove this branch and role"
                  onClick={() => setRows(rows.filter((_, j) => j !== i))}
                >
                  ×
                </Button>
              )}
            </div>
          ))}
          <Button
            variant="secondary"
            onClick={() =>
              setRows([...rows, { branch_id: branches[0]?.id ?? '', role_key: 'teacher', designation: '' }])
            }
          >
            Add another branch
          </Button>
        </fieldset>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={create.isPending}>
            Create staff member
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function EditStaffModal({
  staff,
  branches,
  roles,
  onClose,
}: {
  staff: StaffWithAssignments;
  branches: Branch[];
  roles: Role[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(staff.full_name);
  const [phone, setPhone] = useState(staff.phone ?? '');
  const [code, setCode] = useState(staff.employee_code ?? '');
  const [active, setActive] = useState(staff.active);
  const [error, setError] = useState<string | null>(null);
  const [newRow, setNewRow] = useState<Row>({
    branch_id: branches[0]?.id ?? '',
    role_key: 'teacher',
    designation: '',
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['staff'] });
  const fail = (e: unknown) => setError(friendlyError(e));

  const save = useMutation({
    mutationFn: () =>
      updateStaff(staff.id, {
        full_name: name.trim(),
        phone: phone.trim() || null,
        employee_code: code.trim() || null,
        active,
      }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
    onError: fail,
  });
  const end = useMutation({
    mutationFn: (v: { id: string; to: string | null }) => endAssignment(v.id, v.to),
    onSuccess: refresh,
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (id: string) => removeAssignment(id),
    onSuccess: refresh,
    onError: fail,
  });
  const add = useMutation({
    mutationFn: () => {
      const role = roles.find((r) => r.key === newRow.role_key);
      if (!role) throw new Error('Choose a role.');
      return addAssignment({
        staff_id: staff.id,
        branch_id: newRow.branch_id,
        role_id: role.id,
        designation: newRow.designation.trim() || null,
      });
    },
    onSuccess: refresh,
    onError: fail,
  });

  return (
    <Modal title={`Edit ${staff.full_name}`} onClose={onClose} wide>
      <div className="space-y-4">
        {error && <Notice kind="error">{error}</Notice>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Full name">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Email" hint="The sign-in email cannot be changed here.">
            <input className={inputCls} value={staff.email} disabled />
          </Field>
          <Field label="Phone">
            <input className={inputCls} value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
          <Field label="Employee code">
            <input className={inputCls} value={code} onChange={(e) => setCode(e.target.value)} />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="h-5 w-5"
            checked={active}
            onChange={(e) => setActive(e.target.checked)}
          />{' '}
          Active (inactive people cannot use the system)
        </label>

        <div>
          <h3 className="mb-2 text-sm font-semibold text-slate-700">Branch assignments</h3>
          <ul className="space-y-2">
            {staff.staff_branch_assignments.map((a) => {
              const role = roles.find((r) => r.id === a.role_id);
              return (
                <li
                  key={a.id}
                  className="flex flex-wrap items-center gap-2 rounded-md border border-slate-200 p-2 text-sm"
                >
                  <Badge tone={role?.key === 'super_admin' ? 'blue' : 'slate'}>
                    {role ? roleLabel(role.key, role.display_name) : 'Role'}
                  </Badge>
                  <span>{branches.find((b) => b.id === a.branch_id)?.name}</span>
                  {a.designation && <span className="text-slate-500">· {a.designation}</span>}
                  <label className="ml-auto flex items-center gap-1 text-slate-600">
                    Ends on
                    <input
                      type="date"
                      className="rounded border border-slate-300 px-2 py-1"
                      defaultValue={a.active_to ?? ''}
                      onBlur={(e) => {
                        if ((e.target.value || null) !== a.active_to)
                          end.mutate({ id: a.id, to: e.target.value || null });
                      }}
                    />
                  </label>
                  <Button
                    variant="secondary"
                    onClick={() => remove.mutate(a.id)}
                    loading={remove.isPending && remove.variables === a.id}
                  >
                    Remove
                  </Button>
                </li>
              );
            })}
            {staff.staff_branch_assignments.length === 0 && (
              <li className="text-sm text-slate-500">No assignments. This person cannot see any branch.</li>
            )}
          </ul>
          <div className="mt-3 flex items-start gap-2">
            <div className="flex-1">
              <RoleBranchSelects row={newRow} branches={branches} roles={roles} onChange={setNewRow} />
            </div>
            <Button variant="secondary" onClick={() => add.mutate()} loading={add.isPending}>
              Add
            </Button>
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            Save changes
          </Button>
        </div>
      </div>
    </Modal>
  );
}
