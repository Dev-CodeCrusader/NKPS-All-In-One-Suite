import { useQuery } from '@tanstack/react-query';
import { formatBytes } from '@nkps/shared';
import { RequirePermission } from '../../../access/RequirePermission';
import { DataState, PageHeader, Table, td, th } from '../../../ui';
import { getStorageUsage, listBranches } from '../api';
import { StorageCard } from '../components/StorageCard';
import { UploadTester } from '../components/UploadTester';

export function StoragePage() {
  const usage = useQuery({ queryKey: ['storage-usage'], queryFn: getStorageUsage });
  const branches = useQuery({ queryKey: ['branches'], queryFn: listBranches });
  const rows = [...(usage.data ?? [])].sort((a, b) => b.bytes - a.bytes);
  return (
    <RequirePermission permission="core.storage.view">
      <PageHeader title="Storage" subtitle="How much file space the school is using, and what is using it." />
      <div className="grid gap-4 lg:grid-cols-2">
        <StorageCard />
        <UploadTester />
      </div>
      <h2 className="mb-2 mt-6 font-semibold">Where the space goes</h2>
      <DataState
        isLoading={usage.isLoading || branches.isLoading}
        error={usage.error ?? branches.error}
        isEmpty={rows.length === 0}
        emptyText="No files have been uploaded yet."
        onRetry={() => void usage.refetch()}
      >
        <Table>
          <thead>
            <tr>
              <th className={th}>Branch</th>
              <th className={th}>Module</th>
              <th className={th}>File type</th>
              <th className={`${th} text-right`}>Files</th>
              <th className={`${th} text-right`}>Size</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => (
              <tr key={`${r.branch_id}-${r.module}-${r.kind}-${r.storage_tier}`}>
                <td className={td}>{branches.data?.find((b) => b.id === r.branch_id)?.name ?? '—'}</td>
                <td className={td}>{r.module}</td>
                <td className={td}>{r.kind}</td>
                <td className={`${td} text-right`}>{r.file_count}</td>
                <td className={`${td} text-right`}>{formatBytes(r.bytes)}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      </DataState>
    </RequirePermission>
  );
}
