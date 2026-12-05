import { formatBytes, type Bucket, type FileKind, type UploadLimits } from '@nkps/shared';
import { UserFacingError } from '../errors';
import { planCompression, type CompressionPlan } from './compress';

export type RegisterArgs = {
  p_bucket: Bucket;
  p_branch_id: string;
  p_kind: string;
  p_mime: string;
  p_name: string;
  p_size_bytes: number;
  p_original_size_bytes: number;
  p_sha256: string;
  p_module: string | null;
  p_retention_rule: string | null;
  p_thumb_of: string | null;
};
export type UploadTarget = { url: string; method: 'PUT'; headers: Record<string, string> };

export type UploadDeps = {
  limits: (branchId: string) => Promise<UploadLimits>;
  register: (args: RegisterArgs) => Promise<{ file_id: string; duplicate: boolean; bucket: string }>;
  getUploadTarget: (fileId: string) => Promise<UploadTarget>;
  put: (target: UploadTarget, blob: Blob) => Promise<void>;
  confirm: (fileId: string) => Promise<void>;
  compress: (file: Blob, plan: CompressionPlan) => Promise<Blob>;
  sha256: (blob: Blob) => Promise<string>;
  activeBranchId: () => string | null;
};

export type UploadOptions = {
  bucket: Bucket;
  kind: FileKind;
  branchId?: string;
  module?: string;
  retentionRule?: string;
};

export type UploadResult = {
  fileId: string;
  duplicate: boolean;
  thumbFileId?: string;
  sizeBytes: number;
  originalSizeBytes: number;
};

/**
 * Builds uploadFile(file, { bucket, kind }). Order of work:
 * compress -> check size (before any network call) -> checksum -> register (database decides and de-duplicates)
 * -> signed link from the Worker -> PUT to R2 -> confirm (Worker checks the real size). Photos also get a thumbnail.
 */
export function createUploader(deps: UploadDeps) {
  async function uploadBlob(
    blob: Blob,
    originalSize: number,
    name: string,
    kind: string,
    branchId: string,
    opts: UploadOptions,
    thumbOf: string | null,
  ): Promise<{ fileId: string; duplicate: boolean }> {
    const mime = blob.type || 'application/octet-stream';
    const registered = await deps.register({
      p_bucket: opts.bucket,
      p_branch_id: branchId,
      p_kind: kind,
      p_mime: mime,
      p_name: name,
      p_size_bytes: blob.size,
      p_original_size_bytes: originalSize,
      p_sha256: await deps.sha256(blob),
      p_module: opts.module ?? null,
      p_retention_rule: opts.retentionRule ?? null,
      p_thumb_of: thumbOf,
    });
    if (registered.duplicate) return { fileId: registered.file_id, duplicate: true };
    try {
      await deps.put(await deps.getUploadTarget(registered.file_id), blob);
      await deps.confirm(registered.file_id);
    } catch (error) {
      if (error instanceof UserFacingError) throw error;
      throw new UserFacingError('The upload didn’t finish. Please try again.');
    }
    return { fileId: registered.file_id, duplicate: false };
  }

  return async function uploadFile(file: File, opts: UploadOptions): Promise<UploadResult> {
    const branchId = opts.branchId ?? deps.activeBranchId();
    if (!branchId) throw new UserFacingError('Choose a branch first (not “All branches”).');
    const limits = await deps.limits(branchId);

    const plan = planCompression(opts.kind, file.type, limits);
    const blob = plan ? await deps.compress(file, plan) : file;
    if (blob.size > limits.maxBytes) {
      throw new UserFacingError(
        `This file is too large (${formatBytes(blob.size)}). The limit is ${formatBytes(limits.maxBytes)}.`,
      );
    }

    const main = await uploadBlob(blob, file.size, file.name, opts.kind, branchId, opts, null);
    let thumbFileId: string | undefined;
    if (opts.kind === 'photo' && plan && !main.duplicate) {
      const thumbPlan = planCompression('photo_thumb', file.type, limits);
      if (thumbPlan) {
        const thumb = await deps.compress(file, thumbPlan);
        thumbFileId = (
          await uploadBlob(thumb, file.size, `thumb-${file.name}`, 'photo_thumb', branchId, opts, main.fileId)
        ).fileId;
      }
    }
    return {
      fileId: main.fileId,
      duplicate: main.duplicate,
      thumbFileId,
      sizeBytes: blob.size,
      originalSizeBytes: file.size,
    };
  };
}
