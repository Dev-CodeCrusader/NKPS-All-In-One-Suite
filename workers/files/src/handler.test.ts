import { describe, expect, it, vi } from 'vitest';
import { clampTtl, handleRequest, type Env } from './handler';

const env: Env = {
  SUPABASE_URL: 'https://proj.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  R2_ACCOUNT_ID: 'acct123',
  R2_ACCESS_KEY_ID: 'AKIATEST',
  R2_SECRET_ACCESS_KEY: 'secret',
  ALLOWED_ORIGINS: 'https://suite.nkps.in,http://localhost:5173',
};
const FILE = '3b0c2f46-0d3e-4f5e-8f58-1b1c6e9c9f10';
const ok = {
  allowed: true,
  bucket: 'nkps-private',
  r2_key: 'branch/photo/abc.webp',
  storage_tier: 'hot',
  mime: 'image/webp',
  size_bytes: 4000,
  ttl_seconds: 90,
};
const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(status === 204 ? null : typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers,
  });

function call(path: string, init: RequestInit = {}, fetchImpl = vi.fn(async () => reply(ok))) {
  const request = new Request(`https://files.example${path}`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer user-jwt',
      'Content-Type': 'application/json',
      Origin: 'https://suite.nkps.in',
    },
    body: JSON.stringify({ fileId: FILE }),
    ...init,
  });
  return { fetchImpl, promise: handleRequest(request, env, fetchImpl as never) };
}

describe('access control', () => {
  it('rejects a request with no token and never calls the database', async () => {
    const { fetchImpl, promise } = call('/upload-url', { headers: { 'Content-Type': 'application/json' } });
    expect((await promise).status).toBe(401);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('asks the database with the USER token, the anon key and the core profile', async () => {
    const { fetchImpl, promise } = call('/upload-url');
    await promise;
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://proj.supabase.co/rest/v1/rpc/authorize_file');
    const h = init.headers as Record<string, string>;
    expect(h.Authorization).toBe('Bearer user-jwt');
    expect(h.apikey).toBe('anon-key');
    expect(h['Content-Profile']).toBe('core');
    expect(JSON.parse(init.body as string)).toEqual({ p_file_id: FILE, p_action: 'upload' });
  });
  it('refuses when the database says no, without a link', async () => {
    const { promise } = call(
      '/download-url/' + FILE,
      { method: 'GET', body: undefined },
      vi.fn(async () => reply({ allowed: false, reason: 'denied' })),
    );
    const res = await promise;
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).not.toContain('X-Amz');
  });
  it('passes on an expired or invalid token as 401', async () => {
    const { promise } = call(
      '/upload-url',
      {},
      vi.fn(async () => reply({ message: 'JWT expired' }, 401)),
    );
    expect((await promise).status).toBe(401);
  });
  it('rejects a malformed file id before asking the database', async () => {
    const { fetchImpl, promise } = call('/upload-url', { body: JSON.stringify({ fileId: 'not-a-uuid' }) });
    expect((await promise).status).toBe(400);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('404s unknown routes and 405s wrong methods', async () => {
    expect((await call('/nope').promise).status).toBe(404);
    expect((await call('/upload-url', { method: 'GET', body: undefined }).promise).status).toBe(405);
  });
});

describe('signed links', () => {
  it('returns a presigned PUT bound to the exact key and expiry', async () => {
    const res = await call('/upload-url').promise;
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      url: string;
      method: string;
      headers: Record<string, string>;
      expiresIn: number;
    };
    const link = new URL(body.url);
    expect(link.host).toBe('acct123.r2.cloudflarestorage.com');
    expect(link.pathname).toBe('/nkps-private/branch/photo/abc.webp');
    expect(link.searchParams.get('X-Amz-Expires')).toBe('90');
    expect(link.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    // aws4fetch cannot sign Content-Type (it is an unsignable header), so the signature binds the key, expiry and host.
    expect(link.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
    expect(body.method).toBe('PUT');
    expect(body.headers['Content-Type']).toBe('image/webp');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });
  it('returns a short-lived presigned GET for downloads', async () => {
    const res = await call('/download-url/' + FILE, { method: 'GET', body: undefined }).promise;
    const body = (await res.json()) as { url: string; expiresIn: number };
    const link = new URL(body.url);
    expect(link.searchParams.get('X-Amz-Expires')).toBe('90');
    expect(link.searchParams.get('response-content-type')).toBe('image/webp');
    expect(body.expiresIn).toBe(90);
  });
  it('clamps the lifetime to 60 to 120 seconds whatever the database says', async () => {
    expect(clampTtl(500)).toBe(120);
    expect(clampTtl(5)).toBe(60);
    expect(clampTtl(undefined)).toBe(90);
    const res = await call(
      '/download-url/' + FILE,
      { method: 'GET', body: undefined },
      vi.fn(async () => reply({ ...ok, ttl_seconds: 3600 })),
    ).promise;
    expect(new URL(((await res.json()) as { url: string }).url).searchParams.get('X-Amz-Expires')).toBe(
      '120',
    );
  });
  it('says plainly when a file is archived', async () => {
    const res = await call(
      '/download-url/' + FILE,
      { method: 'GET', body: undefined },
      vi.fn(async () => reply({ ...ok, storage_tier: 'archive' })),
    ).promise;
    expect(res.status).toBe(409);
  });
});

describe('confirm-upload', () => {
  const run = (head: Response, confirm: Response) => {
    const fetchImpl = vi.fn(async (input: Request | string, _init?: RequestInit) => {
      const u = typeof input === 'string' ? input : input.url;
      if (u.includes('authorize_file')) return reply(ok);
      if (u.includes('r2.cloudflarestorage.com')) return head;
      if (u.includes('confirm_file_upload')) return confirm;
      throw new Error('unexpected ' + u);
    });
    return { fetchImpl, promise: call('/confirm-upload', {}, fetchImpl as never).promise };
  };
  it('checks the real size in R2 and tells the database', async () => {
    const { fetchImpl, promise } = run(
      new Response(null, { status: 200, headers: { 'Content-Length': '4000' } }),
      reply(null, 204),
    );
    const res = await promise;
    expect(res.status).toBe(200);
    const confirmCall = fetchImpl.mock.calls.find((c) =>
      String(typeof c[0] === 'string' ? c[0] : c[0].url).includes('confirm_file_upload'),
    )!;
    expect(JSON.parse((confirmCall[1] as RequestInit).body as string)).toEqual({
      p_file_id: FILE,
      p_actual_size: 4000,
    });
  });
  it('reports an upload that never arrived', async () => {
    const { promise } = run(new Response(null, { status: 404 }), reply(null, 204));
    expect((await promise).status).toBe(409);
  });
  it('refuses a size the database does not accept', async () => {
    const { promise } = run(
      new Response(null, { status: 200, headers: { 'Content-Length': '12' } }),
      reply({ message: 'mismatch' }, 400),
    );
    expect((await promise).status).toBe(422);
  });
});

describe('CORS', () => {
  it('answers preflight for the school site', async () => {
    const res = await handleRequest(
      new Request('https://files.example/upload-url', {
        method: 'OPTIONS',
        headers: { Origin: 'https://suite.nkps.in' },
      }),
      env,
    );
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://suite.nkps.in');
  });
  it('never echoes an unknown origin', async () => {
    const res = await handleRequest(
      new Request('https://files.example/upload-url', {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example' },
      }),
      env,
    );
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://suite.nkps.in');
  });
});
