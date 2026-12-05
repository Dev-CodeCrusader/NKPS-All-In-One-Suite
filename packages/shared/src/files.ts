export const BUCKETS = ['nkps-private', 'nkps-sensitive'] as const;
export type Bucket = (typeof BUCKETS)[number];

/** What a file is. Drives compression and the quota breakdown. */
export type FileKind = 'photo' | 'photo_thumb' | 'scan' | 'document' | (string & {});

export const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;

export type UploadLimits = {
  maxBytes: number;
  photoMaxPx: number;
  thumbPx: number;
  photoQuality: number;
  scanMaxPx: number;
  scanQuality: number;
};

export const DEFAULT_UPLOAD_LIMITS: UploadLimits = {
  maxBytes: DEFAULT_MAX_FILE_BYTES,
  photoMaxPx: 512,
  thumbPx: 96,
  photoQuality: 0.8,
  scanMaxPx: 1754,
  scanQuality: 0.7,
};

/** Scale (w, h) down so the longest side is at most maxPx. Never enlarges. Always whole pixels, at least 1. */
export function fitWithin(width: number, height: number, maxPx: number): { width: number; height: number } {
  if (width <= 0 || height <= 0) throw new Error('Image has no size.');
  const longest = Math.max(width, height);
  if (longest <= maxPx) return { width, height };
  const scale = maxPx / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export type QuotaLevel = 'ok' | 'warning' | 'critical';

/** Mirrors core.storage_summary(): warning at the first percentage, critical at the second. */
export function quotaLevel(
  usedBytes: number,
  limitBytes: number,
  warnPct = 70,
  criticalPct = 85,
): QuotaLevel {
  if (limitBytes <= 0) return 'ok';
  const pct = (usedBytes * 100) / limitBytes;
  if (pct >= criticalPct) return 'critical';
  if (pct >= warnPct) return 'warning';
  return 'ok';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${i === 0 ? value : value.toFixed(value >= 100 ? 0 : 1)} ${units[i]}`;
}
