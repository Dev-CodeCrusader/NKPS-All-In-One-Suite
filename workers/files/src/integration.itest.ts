// The REAL Worker handler against REAL PostgREST + PostgreSQL. Only Cloudflare R2 itself is stubbed (there is none here).
// Run with scripts/db/integration.sh
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest, type Env } from './handler';
import { jwtFor, mintJwt, startGateway, USERS, type UserName } from '../../../scripts/integration/harness';

let gateway: Awaited<ReturnType<typeof startGateway>>;
let env: Env;
let b1: string;
const r2Objects = new Map<string, number>(); // key -> size, as if uploaded to R2

// Everything goes to the real database gateway, except R2, which is simulated: HEAD returns what was "uploaded".
const fetchImpl = async (input: Request | string, init?: RequestInit): Promise<Response> => {
  const req = typeof input === 'string' ? new Request(input, init) : input;
  if (new URL(req.url).hostname.endsWith('r2.cloudflarestorage.com')) {
    const key = new URL(req.url).pathname.slice(1);
    const size = r2Objects.get(key);
    return size === undefined
      ? new Response(null, { status: 404 })
      : new Response(null, { status: 200, headers: { 'Content-Length': String(size) } });
  }
  return fetch(req, init);
};

const call = (path: string, user: UserName | string | null, body?: unknown, method = 'POST') =>
  handleRequest(
    new Request(`https://files.example${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(user ? { Authorization: `Bearer ${user in USERS ? jwtFor(user as UserName) : user}` } : {}),
      },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    }),
    env,
    fetchImpl as never,
  );

async function rpc(user: UserName, fn: string, args: unknown) {
  const res = await fetch(`${gateway.url}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: 'anon',
      Authorization: `Bearer ${jwtFor(user)}`,
      'Content-Profile': 'core',
    },
    body: JSON.stringify(args),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

beforeAll(async () => {
  gateway = await startGateway();
  env = {
    SUPABASE_URL: gateway.url,
    SUPABASE_ANON_KEY: 'anon',
    R2_ACCOUNT_ID: 'acct',
    R2_ACCESS_KEY_ID: 'AKIATEST',
    R2_SECRET_ACCESS_KEY: 'secret',
  };
  const branches = await fetch(`${gateway.url}/rest/v1/branches?select=id,code&code=eq.B1`, {
    headers: { 'Accept-Profile': 'core', Authorization: `Bearer ${jwtFor('admin')}`, apikey: 'anon' },
  });
  b1 = ((await branches.json()) as { id: string }[])[0]!.id;
});
afterAll(async () => {
  await gateway.close();
});

describe('the whole upload and download path, with the real database deciding', () => {
  let fileId = '';
  let key = '';

  it('registers a 4 MB-class photo record as a teacher', async () => {
    const r = await rpc('teacherA', 'register_file', {
      p_bucket: 'nkps-private',
      p_branch_id: b1,
      p_kind: 'photo',
      p_mime: 'image/webp',
      p_name: 'me.webp',
      p_size_bytes: 21000,
      p_original_size_bytes: 4_194_304,
      p_sha256: 'e'.repeat(64),
      p_module: 'core',
      p_retention_rule: null,
      p_thumb_of: null,
    });
    expect(r.status).toBe(200);
    fileId = r.body.file_id;
  });

  it('refuses the upload link without a token, or with a forged or expired one', async () => {
    expect((await call('/upload-url', null, { fileId })).status).toBe(401);
    expect(
      (
        await call(
          '/upload-url',
          mintJwt(USERS.teacherA, { secret: 'a-completely-different-secret-value-xxxxxxxx' }),
          { fileId },
        )
      ).status,
    ).toBe(401);
    expect(
      (await call('/upload-url', mintJwt(USERS.teacherA, { expiresInSeconds: -30 }), { fileId })).status,
    ).toBe(401);
  });

  it('refuses the upload link to everyone except the owner', async () => {
    for (const u of ['teacherB', 'both', 'visitor', 'admin'] as UserName[])
      expect((await call('/upload-url', u, { fileId })).status, u).toBe(403);
  });

  it('gives the owner a presigned PUT that expires', async () => {
    const res = await call('/upload-url', 'teacherA', { fileId });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; headers: Record<string, string> };
    const url = new URL(body.url);
    expect(url.pathname).toMatch(new RegExp(`^/nkps-private/${b1}/photo/${fileId}\\.webp$`));
    expect(Number(url.searchParams.get('X-Amz-Expires'))).toBeGreaterThanOrEqual(60);
    expect(Number(url.searchParams.get('X-Amz-Expires'))).toBeLessThanOrEqual(120);
    expect(body.headers['Content-Type']).toBe('image/webp');
    key = url.pathname.slice(1);
  });

  it('cannot be downloaded before the upload is confirmed', async () => {
    expect((await call(`/download-url/${fileId}`, 'both', undefined, 'GET')).status).toBe(403);
  });

  it('does not confirm an upload that never reached R2', async () => {
    expect((await call('/confirm-upload', 'teacherA', { fileId })).status).toBe(409);
  });

  it('does not confirm an upload of the wrong size', async () => {
    r2Objects.set(key, 12345);
    expect((await call('/confirm-upload', 'teacherA', { fileId })).status).toBe(422);
  });

  it('confirms once the real size matches, and marks the file ready', async () => {
    r2Objects.set(key, 21000);
    const res = await call('/confirm-upload', 'teacherA', { fileId });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, sizeBytes: 21000 });
    const row = await fetch(`${gateway.url}/rest/v1/files?select=upload_status&id=eq.${fileId}`, {
      headers: { 'Accept-Profile': 'core', Authorization: `Bearer ${jwtFor('teacherA')}`, apikey: 'anon' },
    });
    expect(await row.json()).toEqual([{ upload_status: 'ready' }]);
    expect((await call('/upload-url', 'teacherA', { fileId })).status).toBe(403); // no second upload into a finished file
  });

  it('lets same-branch colleagues download through a short-lived link', async () => {
    for (const u of ['both', 'teacherA'] as UserName[]) {
      const res = await call(`/download-url/${fileId}`, u, undefined, 'GET');
      expect(res.status, u).toBe(200);
      const body = (await res.json()) as { url: string; expiresIn: number };
      expect(body.expiresIn).toBeLessThanOrEqual(120);
      expect(new URL(body.url).searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('refuses a user without permission, and a user in another branch, with no link and no hint', async () => {
    for (const u of ['visitor', 'teacherB'] as UserName[]) {
      const res = await call(`/download-url/${fileId}`, u, undefined, 'GET');
      expect(res.status, u).toBe(403);
      const text = JSON.stringify(await res.json());
      expect(text).not.toContain('X-Amz');
      expect(text).not.toContain(key);
    }
  });

  it('refuses an unknown file the same way as a forbidden one', async () => {
    expect(
      (await call('/download-url/11111111-1111-4111-8111-111111111111', 'admin', undefined, 'GET')).status,
    ).toBe(403);
  });

  it('honours a lifetime change made in Settings (clamped to 60 to 120 seconds)', async () => {
    const admin = {
      'Content-Type': 'application/json',
      apikey: 'anon',
      Authorization: `Bearer ${jwtFor('admin')}`,
      'Content-Profile': 'core',
      'Accept-Profile': 'core',
      Prefer: 'return=minimal',
    };
    const set = (v: number) =>
      fetch(`${gateway.url}/rest/v1/settings?key=eq.files.signed_url_seconds`, {
        method: 'PATCH',
        headers: admin,
        body: JSON.stringify({ value: v }),
      });
    await set(100);
    expect(
      Number(
        new URL(
          (
            (await (await call(`/download-url/${fileId}`, 'both', undefined, 'GET')).json()) as {
              url: string;
            }
          ).url,
        ).searchParams.get('X-Amz-Expires'),
      ),
    ).toBe(100);
    await set(9999);
    expect(
      Number(
        new URL(
          (
            (await (await call(`/download-url/${fileId}`, 'both', undefined, 'GET')).json()) as {
              url: string;
            }
          ).url,
        ).searchParams.get('X-Amz-Expires'),
      ),
    ).toBe(120);
    await set(90);
  });

  it('logs sensitive-bucket downloads in the audit log', async () => {
    const reg = await rpc('admin', 'register_file', {
      p_bucket: 'nkps-sensitive',
      p_branch_id: b1,
      p_kind: 'id_proof',
      p_mime: 'image/jpeg',
      p_name: 'id.jpg',
      p_size_bytes: 3000,
      p_original_size_bytes: 3000,
      p_sha256: 'f'.repeat(64),
      p_module: null,
      p_retention_rule: null,
      p_thumb_of: null,
    });
    const id = reg.body.file_id as string;
    const up = (await (await call('/upload-url', 'admin', { fileId: id })).json()) as { url: string };
    r2Objects.set(new URL(up.url).pathname.slice(1), 3000);
    expect((await call('/confirm-upload', 'admin', { fileId: id })).status).toBe(200);
    expect((await call(`/download-url/${id}`, 'teacherA', undefined, 'GET')).status).toBe(403); // teachers have no sensitive access
    expect((await call(`/download-url/${id}`, 'admin', undefined, 'GET')).status).toBe(200);
    const audit = await fetch(
      `${gateway.url}/rest/v1/audit_log?select=action,reason&action=eq.view&row_id=eq.${id}`,
      { headers: { 'Accept-Profile': 'core', Authorization: `Bearer ${jwtFor('admin')}`, apikey: 'anon' } },
    );
    expect(await audit.json()).toEqual([{ action: 'view', reason: 'File download' }]);
  });
});
