import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { formatBytes, type Bucket } from '@nkps/shared';
import { useBranch } from '../../../branch/BranchProvider';
import { friendlyError } from '../../../lib/errors';
import { getDownloadUrl, uploadFile, type UploadResult } from '../../../lib/files';
import { Button, Card, Field, Notice, inputCls } from '../../../ui';

/** Lets IT Admin prove the whole file path works: compress, upload to R2, then open through a short-lived link. */
export function UploadTester() {
  const { activeBranchId } = useBranch();
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState('photo');
  const [bucket, setBucket] = useState<Bucket>('nkps-private');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<UploadResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);

  async function upload() {
    if (!file) return;
    setBusy(true);
    setError(null);
    setDetail(null);
    setResult(null);
    setLink(null);
    try {
      setResult(await uploadFile(file, { bucket, kind, module: 'core' }));
      await qc.invalidateQueries({ queryKey: ['storage-summary'] });
      await qc.invalidateQueries({ queryKey: ['storage-usage'] });
    } catch (e) {
      setError(friendlyError(e));
      setDetail((e as { detail?: string }).detail ?? null);
    }
    setBusy(false);
  }
  async function open() {
    if (!result) return;
    setError(null);
    try {
      const { url, expiresIn } = await getDownloadUrl(result.fileId);
      setLink(`Link works for ${expiresIn} seconds.`);
      window.open(url, '_blank', 'noopener');
    } catch (e) {
      setError(friendlyError(e));
    }
  }

  return (
    <Card>
      <h2 className="mb-1 font-semibold">Test an upload</h2>
      <p className="mb-3 text-sm text-slate-600">
        Pick any image or PDF. Photos and scans are made smaller before they are sent.{' '}
        {!activeBranchId && 'Choose a branch at the top first.'}
      </p>
      <div className="space-y-3">
        {error && (
          <Notice kind="error">
            {error}
            {detail && (
              <p className="mt-2 break-words font-mono text-xs">Technical detail for IT Admin: {detail}</p>
            )}
          </Notice>
        )}
        <Field label="File">
          <input
            className={inputCls}
            type="file"
            accept="image/*,application/pdf"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setResult(null);
              setLink(null);
            }}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Type">
            <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="photo">Photo (small WebP)</option>
              <option value="scan">Scan (JPEG)</option>
              <option value="document">Document (unchanged)</option>
            </select>
          </Field>
          <Field label="Bucket">
            <select className={inputCls} value={bucket} onChange={(e) => setBucket(e.target.value as Bucket)}>
              <option value="nkps-private">Private</option>
              <option value="nkps-sensitive">Sensitive</option>
            </select>
          </Field>
        </div>
        <Button onClick={() => void upload()} disabled={!file || !activeBranchId} loading={busy}>
          Upload
        </Button>
        {result && (
          <Notice kind="success">
            {result.duplicate ? 'This exact file was already stored, so it was reused.' : 'Uploaded.'}{' '}
            Original {formatBytes(result.originalSizeBytes)}, stored {formatBytes(result.sizeBytes)}.
            <div className="mt-2 flex items-center gap-3">
              <Button variant="secondary" onClick={() => void open()}>
                Open file
              </Button>
              {link && <span>{link}</span>}
            </div>
          </Notice>
        )}
      </div>
    </Card>
  );
}
