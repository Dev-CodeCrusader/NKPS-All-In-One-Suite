import { useQuery } from '@tanstack/react-query';
import { formatBytes } from '@nkps/shared';
import { Card, DataState, Notice } from '../../../ui';
import { getStorageSummary } from '../api';

const bar = { ok: 'bg-green-600', warning: 'bg-amber-500', critical: 'bg-red-600' } as const;

export function StorageCard() {
  const q = useQuery({ queryKey: ['storage-summary'], queryFn: getStorageSummary });
  const s = q.data;
  return (
    <Card>
      <h2 className="mb-3 font-semibold">File storage</h2>
      <DataState isLoading={q.isLoading} error={q.error} onRetry={() => void q.refetch()}>
        {s && (
          <div className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-2xl font-semibold">{s.pct}%</span>
              <span className="text-sm text-slate-600">
                {formatBytes(s.used_bytes)} of {formatBytes(s.limit_bytes)} used
              </span>
            </div>
            <div
              className="h-3 overflow-hidden rounded-full bg-slate-200"
              role="progressbar"
              aria-valuenow={s.pct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Storage used"
            >
              <div className={`h-full ${bar[s.level]}`} style={{ width: `${Math.min(100, s.pct)}%` }} />
            </div>
            {s.level === 'warning' && (
              <Notice kind="warning">
                Storage is above {s.warn_pct}%. Plan to archive older files soon.
              </Notice>
            )}
            {s.level === 'critical' && (
              <Notice kind="error">
                Storage is above {s.critical_pct}%. Archive old files now so uploads keep working.
              </Notice>
            )}
          </div>
        )}
      </DataState>
    </Card>
  );
}
