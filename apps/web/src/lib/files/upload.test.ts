import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_UPLOAD_LIMITS } from '@nkps/shared';
import { planCompression } from './compress';
import { createUploader, type UploadDeps } from './upload';
import { sha256Hex } from './hash';

const MB = 1024 * 1024;
const fileOf = (size: number, type: string, name = 'f') => new File([new Uint8Array(size)], name, { type });

function setup(over: Partial<UploadDeps> = {}) {
  const calls: string[] = [];
  const deps: UploadDeps = {
    limits: async () => DEFAULT_UPLOAD_LIMITS,
    activeBranchId: () => 'branch-1',
    compress: vi.fn(async (_f, plan) => {
      calls.push(`compress:${plan.maxPx}`);
      return new Blob([new Uint8Array(plan.maxPx * 10)], { type: plan.mime });
    }),
    sha256: vi.fn(async (b: Blob) => {
      calls.push('sha');
      return 'h' + b.size;
    }),
    register: vi.fn(async (a) => {
      calls.push(`register:${a.p_kind}`);
      return { file_id: `id-${a.p_kind}`, duplicate: false, bucket: a.p_bucket };
    }),
    getUploadTarget: vi.fn(async (id) => {
      calls.push(`link:${id}`);
      return { url: 'https://r2/put', method: 'PUT' as const, headers: { 'Content-Type': 'x' } };
    }),
    put: vi.fn(async () => {
      calls.push('put');
    }),
    confirm: vi.fn(async (id) => {
      calls.push(`confirm:${id}`);
    }),
    ...over,
  };
  return { deps, calls, upload: createUploader(deps) };
}

describe('uploadFile', () => {
  it('compresses a 4 MB photo before upload, then uploads, then confirms', async () => {
    const { upload, calls, deps } = setup();
    const result = await upload(fileOf(4 * MB, 'image/jpeg', 'me.jpg'), {
      bucket: 'nkps-private',
      kind: 'photo',
    });
    expect(result.originalSizeBytes).toBe(4 * MB);
    expect(result.sizeBytes).toBeLessThan(50 * 1024); // tiny WebP, not 4 MB
    expect(calls.slice(0, 6)).toEqual([
      'compress:512',
      'sha',
      'register:photo',
      'link:id-photo',
      'put',
      'confirm:id-photo',
    ]);
    const putBlob = (deps.put as ReturnType<typeof vi.fn>).mock.calls[0]![1] as Blob;
    expect(putBlob.type).toBe('image/webp');
  });
  it('also stores a 96 px thumbnail linked to the photo', async () => {
    const { upload, calls, deps } = setup();
    const result = await upload(fileOf(2 * MB, 'image/png'), { bucket: 'nkps-private', kind: 'photo' });
    expect(calls).toContain('compress:96');
    expect(result.thumbFileId).toBe('id-photo_thumb');
    const thumbRegister = (deps.register as ReturnType<typeof vi.fn>).mock.calls[1]![0];
    expect(thumbRegister.p_kind).toBe('photo_thumb');
    expect(thumbRegister.p_thumb_of).toBe('id-photo');
  });
  it('compresses scans to JPEG at the scan size', async () => {
    const { upload, deps } = setup();
    await upload(fileOf(4 * MB, 'image/png'), { bucket: 'nkps-private', kind: 'scan' });
    const blob = (deps.put as ReturnType<typeof vi.fn>).mock.calls[0]![1] as Blob;
    expect(blob.type).toBe('image/jpeg');
  });
  it('reuses an identical file instead of uploading it again', async () => {
    const { upload, calls } = setup({
      register: vi.fn(async (a) => ({ file_id: 'existing', duplicate: true, bucket: a.p_bucket })),
    });
    const result = await upload(fileOf(1000, 'application/pdf'), {
      bucket: 'nkps-private',
      kind: 'document',
    });
    expect(result).toMatchObject({ fileId: 'existing', duplicate: true });
    expect(calls).not.toContain('put');
  });
  it('refuses an oversized file before any network call', async () => {
    const { upload, deps } = setup();
    await expect(
      upload(fileOf(6 * MB, 'application/pdf', 'big.pdf'), { bucket: 'nkps-private', kind: 'document' }),
    ).rejects.toThrow('This file is too large (6.0 MB). The limit is 5.0 MB.');
    expect(deps.register).not.toHaveBeenCalled();
  });
  it('asks for a branch when "All branches" is selected', async () => {
    const { upload } = setup({ activeBranchId: () => null });
    await expect(
      upload(fileOf(10, 'application/pdf'), { bucket: 'nkps-private', kind: 'document' }),
    ).rejects.toThrow('Choose a branch first');
  });
  it('turns a failed PUT into a plain message and never confirms', async () => {
    const { upload, deps } = setup({
      put: vi.fn(async () => {
        throw new Error('R2 answered 403');
      }),
    });
    await expect(
      upload(fileOf(10, 'application/pdf'), { bucket: 'nkps-private', kind: 'document' }),
    ).rejects.toThrow('The upload didn’t finish. Please try again.');
    expect(deps.confirm).not.toHaveBeenCalled();
  });
  it('keeps the database’s own refusal message', async () => {
    const { upload } = setup({
      register: vi.fn(async () => {
        throw { code: '42501', message: 'You are not allowed to upload files here.' };
      }),
    });
    await expect(
      upload(fileOf(10, 'application/pdf'), { bucket: 'nkps-private', kind: 'document' }),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('planCompression', () => {
  const L = DEFAULT_UPLOAD_LIMITS;
  it('plans WebP photos, JPEG scans, and leaves other files alone', () => {
    expect(planCompression('photo', 'image/jpeg', L)).toEqual({
      mime: 'image/webp',
      maxPx: 512,
      quality: 0.8,
    });
    expect(planCompression('photo_thumb', 'image/png', L)?.maxPx).toBe(96);
    expect(planCompression('scan', 'image/png', L)).toEqual({
      mime: 'image/jpeg',
      maxPx: 1754,
      quality: 0.7,
    });
    expect(planCompression('document', 'application/pdf', L)).toBeNull();
    expect(planCompression('photo', 'image/svg+xml', L)).toBeNull();
  });
});

describe('sha256Hex', () => {
  it('matches the known SHA-256 of "abc"', async () => {
    expect(await sha256Hex(new Blob(['abc']))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
  it('is the same for identical bytes and different otherwise', async () => {
    expect(await sha256Hex(new Blob(['a']))).toBe(await sha256Hex(new Blob(['a'])));
    expect(await sha256Hex(new Blob(['a']))).not.toBe(await sha256Hex(new Blob(['b'])));
  });
});
