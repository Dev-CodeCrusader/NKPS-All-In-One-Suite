import { DEFAULT_UPLOAD_LIMITS, type UploadLimits } from '@nkps/shared';
import { env } from '../env';
import { UserFacingError } from '../errors';
import { core, supabase } from '../supabase';
import { compressImage } from './compress';
import { sha256Hex } from './hash';
import { createUploader, type UploadTarget } from './upload';

export type { UploadOptions, UploadResult } from './upload';

let activeBranchGetter: () => string | null = () => null;
/** BranchProvider registers this so uploadFile(file, { bucket, kind }) knows the current branch. */
export function setActiveBranchGetter(fn: () => string | null) {
  activeBranchGetter = fn;
}

async function token(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new UserFacingError('Please sign in again.');
  return data.session.access_token;
}

async function worker<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${env.filesWorkerUrl}${path}`, {
    ...init,
    headers: {
      ...(init.headers ?? {}),
      Authorization: `Bearer ${await token()}`,
      'Content-Type': 'application/json',
    },
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new UserFacingError(body.error ?? 'The file service is not available. Try again.');
  return body;
}

async function loadLimits(branchId: string): Promise<UploadLimits> {
  const { data } = await core()
    .from('settings')
    .select('key, value, branch_id')
    .like('key', 'files.%')
    .is('deleted_at', null);
  const pick = (key: string): number | undefined => {
    const rows = (data ?? []).filter((r) => r.key === key);
    const row = rows.find((r) => r.branch_id === branchId) ?? rows.find((r) => r.branch_id === null);
    return typeof row?.value === 'number' ? row.value : undefined;
  };
  return {
    maxBytes: pick('files.max_size_bytes') ?? DEFAULT_UPLOAD_LIMITS.maxBytes,
    photoMaxPx: pick('files.photo_max_px') ?? DEFAULT_UPLOAD_LIMITS.photoMaxPx,
    thumbPx: pick('files.thumb_px') ?? DEFAULT_UPLOAD_LIMITS.thumbPx,
    photoQuality: pick('files.photo_quality') ?? DEFAULT_UPLOAD_LIMITS.photoQuality,
    scanMaxPx: pick('files.scan_max_px') ?? DEFAULT_UPLOAD_LIMITS.scanMaxPx,
    scanQuality: pick('files.scan_quality') ?? DEFAULT_UPLOAD_LIMITS.scanQuality,
  };
}

/** The one way modules put files into R2:  await uploadFile(file, { bucket: 'nkps-private', kind: 'photo' }) */
export const uploadFile = createUploader({
  limits: loadLimits,
  activeBranchId: () => activeBranchGetter(),
  compress: compressImage,
  sha256: sha256Hex,
  register: async (args) => {
    const { data, error } = await core().rpc('register_file', args);
    if (error) throw error;
    return data as { file_id: string; duplicate: boolean; bucket: string };
  },
  getUploadTarget: (fileId) =>
    worker<UploadTarget>('/upload-url', { method: 'POST', body: JSON.stringify({ fileId }) }),
  put: async (target, blob) => {
    const res = await fetch(target.url, { method: target.method, headers: target.headers, body: blob });
    if (!res.ok) throw new Error(`R2 answered ${res.status}`);
  },
  confirm: async (fileId) => {
    await worker('/confirm-upload', { method: 'POST', body: JSON.stringify({ fileId }) });
  },
});

/** A short-lived signed link (60 to 120 seconds). Ask again each time; never store it. */
export async function getDownloadUrl(fileId: string): Promise<{ url: string; expiresIn: number }> {
  return worker<{ url: string; expiresIn: number }>(`/download-url/${fileId}`, { method: 'GET' });
}
