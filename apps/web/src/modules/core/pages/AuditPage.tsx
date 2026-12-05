import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AuditRow } from '@nkps/shared';
import { RequirePermission } from '../../../access/RequirePermission';
import { Badge, Button, DataState, Field, PageHeader, Table, inputCls, td, th } from '../../../ui';
import { AUDIT_PAGE_SIZE, listAudit, listBranches, listStaff, type AuditFilters } from '../api';
import { formatDateTime } from '../../../lib/format';
import { actionLabel, changedKeys } from '../auditDiff';

const TABLES = [
  'branches',
  'staff',
  'staff_branch_assignments',
  'roles',
  'role_permissions',
  'user_permissions',
  'modules',
  'branch_modules',
  'settings',
  'files',
  'notification_channels',
];

function Details({ row }: { row: AuditRow }) {
  if (row.action === 'view') return <span>{row.reason}</span>;
  const keys = changedKeys(row.old_values, row.new_values);
  if (row.action === 'insert')
    return (
      <span className="text-slate-500">
        {String(
          row.new_values?.name ??
            row.new_values?.full_name ??
            row.new_values?.key ??
            row.new_values?.title ??
            'New record',
        )}
      </span>
    );
  if (keys.length === 0) return null;
  return (
    <details>
      <summary className="cursor-pointer text-brand-700">{keys.join(', ')}</summary>
      <dl className="mt-1 space-y-1 text-xs">
        {keys.map((k) => (
          <div key={k}>
            <dt className="font-semibold">{k}</dt>
            <dd className="text-slate-500">
              {JSON.stringify(row.old_values?.[k] ?? null)} → {JSON.stringify(row.new_values?.[k] ?? null)}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

export function AuditPage() {
  const [filters, setFilters] = useState<AuditFilters>({});
  const [page, setPage] = useState(0);
  const staff = useQuery({ queryKey: ['staff'], queryFn: listStaff });
  const branches = useQuery({ queryKey: ['branches'], queryFn: listBranches });
  const q = useQuery({
    queryKey: ['audit', filters, page],
    queryFn: () => listAudit(filters, page),
    placeholderData: (prev) => prev,
  });
  const set = (k: keyof AuditFilters) => (e: { target: { value: string } }) => {
    setPage(0);
    setFilters({ ...filters, [k]: e.target.value || undefined });
  };
  const who = (id: string | null) =>
    id ? (staff.data?.find((s) => s.id === id)?.full_name ?? `Staff ${id.slice(0, 8)}`) : 'System';
  const total = q.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / AUDIT_PAGE_SIZE));

  return (
    <RequirePermission permission="core.audit.view">
      <PageHeader
        title="Audit log"
        subtitle="A permanent record of who changed what, and who opened sensitive information. It cannot be edited or deleted. Times are in the branch’s time zone (India time by default)."
      />
      <div className="mb-4 grid gap-3 rounded-lg border border-slate-200 bg-white p-3 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="What">
          <select className={inputCls} value={filters.table ?? ''} onChange={set('table')}>
            <option value="">Everything</option>
            {TABLES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Action">
          <select className={inputCls} value={filters.action ?? ''} onChange={set('action')}>
            <option value="">Any</option>
            {['insert', 'update', 'soft_delete', 'restore', 'view'].map((a) => (
              <option key={a} value={a}>
                {actionLabel(a)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Who">
          <select className={inputCls} value={filters.actor ?? ''} onChange={set('actor')}>
            <option value="">Anyone</option>
            {staff.data?.map((s) => (
              <option key={s.id} value={s.id}>
                {s.full_name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Branch">
          <select className={inputCls} value={filters.branch ?? ''} onChange={set('branch')}>
            <option value="">All</option>
            {branches.data?.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="From">
          <input className={inputCls} type="date" value={filters.from ?? ''} onChange={set('from')} />
        </Field>
        <Field label="To">
          <input className={inputCls} type="date" value={filters.to ?? ''} onChange={set('to')} />
        </Field>
      </div>
      <DataState
        isLoading={q.isLoading}
        error={q.error}
        isEmpty={q.data?.rows.length === 0}
        emptyText="No records match these filters."
        onRetry={() => void q.refetch()}
      >
        <Table>
          <thead>
            <tr>
              <th className={th}>When</th>
              <th className={th}>Who</th>
              <th className={th}>Action</th>
              <th className={th}>What</th>
              <th className={th}>Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {q.data?.rows.map((r) => (
              <tr key={r.id}>
                <td className={`${td} whitespace-nowrap`}>
                  {formatDateTime(r.created_at, branches.data?.find((b) => b.id === r.branch_id)?.timezone)}
                </td>
                <td className={td}>{who(r.actor_staff_id)}</td>
                <td className={td}>
                  <Badge
                    tone={
                      r.action === 'view'
                        ? 'amber'
                        : r.action === 'soft_delete'
                          ? 'red'
                          : r.action === 'insert'
                            ? 'green'
                            : 'slate'
                    }
                  >
                    {actionLabel(r.action)}
                  </Badge>
                </td>
                <td className={td}>
                  {r.table_schema}.{r.table_name}
                </td>
                <td className={td}>
                  <Details row={r} />
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
        <div className="mt-3 flex items-center justify-between text-sm text-slate-600">
          <span>
            {total} records · page {page + 1} of {pages}
          </span>
          <span className="flex gap-2">
            <Button variant="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>
              Newer
            </Button>
            <Button variant="secondary" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
              Older
            </Button>
          </span>
        </div>
      </DataState>
    </RequirePermission>
  );
}
