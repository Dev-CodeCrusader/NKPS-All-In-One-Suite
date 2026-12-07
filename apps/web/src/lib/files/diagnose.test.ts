import { describe, expect, it } from 'vitest';
import { DEFAULT_UPLOAD_LIMITS } from '@nkps/shared';
import { UserFacingError, friendlyError } from '../errors';
import { explainNetworkFailure, explainPutFailure, StorageStepError } from './diagnose';
import { createUploader, type UploadDeps } from './upload';

const R2 = 'acct123.r2.cloudflarestorage.com';
const xml = (code: string) => `<?xml version="1.0"?><Error><Code>${code}</Code><Message>x</Message></Error>`;

describe('explainPutFailure', () => {
  it.each([
    ['AccessDenied', 403, 'Storage refused the upload'],
    ['InvalidAccessKeyId', 403, 'Storage refused the upload'],
    ['SignatureDoesNotMatch', 403, 'did not accept the upload link'],
    ['NoSuchBucket', 404, 'could not find the bucket'],
    ['ExpiredRequest', 403, 'ran out before the upload started'],
    ['RequestTimeTooSkewed', 403, 'ran out before the upload started'],
  ])('%s becomes a plain instruction', (code, status, words) => {
    const e = explainPutFailure(status, xml(code), R2);
    expect(e.message).toContain(words);
    expect(e.detail).toContain(`${status} ${code}`);
    expect(e.step).toBe('put');
  });
  it('still helps when the body is empty', () => {
    expect(explainPutFailure(403, '', R2).message).toContain('Storage refused the upload');
    expect(explainPutFailure(404, '', R2).message).toContain('could not find the bucket');
    expect(explainPutFailure(500, '', R2).message).toBe(
      'Storage could not accept the file. Please try again.',
    );
  });
  it('is a user-facing error, so the screen shows it as written', () => {
    expect(friendlyError(explainPutFailure(403, xml('AccessDenied'), R2))).toContain(
      'Storage refused the upload',
    );
  });
});

describe('explainNetworkFailure', () => {
  it('points at the bucket CORS for a failed upload', () => {
    const e = explainNetworkFailure('put', R2, 'Failed to fetch');
    expect(e.message).toContain('CORS');
    expect(e.detail).toContain(R2);
    expect(e.detail).toContain('Content-Security-Policy');
  });
  it('points at the Worker’s allowed website for a failed link request', () => {
    const e = explainNetworkFailure('link', 'nkps-files.me.workers.dev', 'Failed to fetch');
    expect(e.message).toContain('Worker allows this website');
    expect(e.detail).toContain('ALLOWED_ORIGINS');
    expect(e.detail).toContain('VITE_FILES_WORKER_URL');
  });
  it('never contains a signed link, key or token', () => {
    const all = [
      explainNetworkFailure('put', R2, 'Failed to fetch'),
      explainPutFailure(403, xml('AccessDenied'), R2),
    ];
    for (const e of all)
      expect(`${e.message} ${e.detail}`).not.toMatch(/X-Amz|Signature=|Bearer|https?:\/\//i);
  });
});

describe('the uploader keeps the explanation', () => {
  const base = (put: UploadDeps['put']): UploadDeps => ({
    limits: async () => DEFAULT_UPLOAD_LIMITS,
    activeBranchId: () => 'b1',
    compress: async (f) => f,
    sha256: async () => 'h',
    register: async (a) => ({ file_id: 'f1', duplicate: false, bucket: a.p_bucket }),
    getUploadTarget: async () => ({ url: 'https://r2/put', method: 'PUT', headers: {} }),
    put,
    confirm: async () => {},
  });
  it('lets a StorageStepError through instead of replacing it with the generic message', async () => {
    const upload = createUploader(
      base(async () => {
        throw explainPutFailure(403, xml('AccessDenied'), R2);
      }),
    );
    const err = await upload(new File(['x'], 'a.pdf', { type: 'application/pdf' }), {
      bucket: 'nkps-private',
      kind: 'document',
    }).catch((e) => e);
    expect(err).toBeInstanceOf(StorageStepError);
    expect(err.message).toContain('Storage refused the upload');
  });
  it('still uses the generic message for an unexplained failure', async () => {
    const upload = createUploader(
      base(async () => {
        throw new Error('boom');
      }),
    );
    const err = await upload(new File(['x'], 'a.pdf', { type: 'application/pdf' }), {
      bucket: 'nkps-private',
      kind: 'document',
    }).catch((e) => e);
    expect(err).toBeInstanceOf(UserFacingError);
    expect(err.message).toBe('The upload didn’t finish. Please try again.');
  });
});
