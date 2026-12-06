import { useQuery } from '@tanstack/react-query';
import { formatBytes } from '@nkps/shared';
import { RequirePermission } from '../../../access/RequirePermission';
import { DataState, PageHeader, ResponsiveTable } from '../../../ui';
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
        <ResponsiveTable
          rows={rows}
          rowKey={(r) => `${r.branch_id}-${r.module}-${r.kind}-${r.storage_tier}`}
          columns={[
            {
              header: 'Branch',
              mobile: 'title',
              cell: (r) => branches.data?.find((b) => b.id === r.branch_id)?.name ?? '—',
            },
            { header: 'Module', cell: (r) => r.module },
            { header: 'File type', cell: (r) => r.kind },
            { header: 'Files', align: 'right', cell: (r) => r.file_count },
            { header: 'Size', align: 'right', cell: (r) => formatBytes(r.bytes) },
          ]}
        />
      </DataState>
    </RequirePermission>
  );
}
