import { describe, expect, it, vi } from 'vitest';
import { clampTtl, handleRequest, inspectKey, type Env } from './handler';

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

describe('setup mistakes are named, not hidden', () => {
  const run = (over: Partial<Env>, fetchImpl = vi.fn(async () => reply(ok))) => {
    const request = new Request('https://files.example/upload-url', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer user-jwt',
        'Content-Type': 'application/json',
        Origin: 'https://suite.nkps.in',
      },
      body: JSON.stringify({ fileId: FILE }),
    });
    return { fetchImpl, promise: handleRequest(request, { ...env, ...over }, fetchImpl as never) };
  };
  const detailOf = async (res: Response) => (await res.json()) as { error: string; detail?: string };

  it('says when SUPABASE_URL is still the placeholder, and never calls anyone', async () => {
    const { fetchImpl, promise } = run({ SUPABASE_URL: 'https://YOUR-PROJECT-REF.supabase.co' });
    const res = await promise;
    expect(res.status).toBe(500);
    expect((await detailOf(res)).detail).toContain('still the placeholder');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('names a missing secret, but never prints any value', async () => {
    const res = await run({ R2_SECRET_ACCESS_KEY: '', R2_ACCESS_KEY_ID: 'AKIA-DISTINCT-VALUE-12345' })
      .promise;
    const body = await detailOf(res);
    expect(res.status).toBe(500);
    expect(body.detail).toContain('R2_SECRET_ACCESS_KEY');
    expect(JSON.stringify(body)).not.toContain('AKIA-DISTINCT-VALUE-12345');
  });
  it('explains a wrong anon key (Supabase says "Invalid API key") instead of asking people to sign in again', async () => {
    const res = await run(
      {},
      vi.fn(async () => reply({ message: 'Invalid API key' }, 401)),
    ).promise;
    expect(res.status).toBe(500);
    expect((await detailOf(res)).detail).toContain('SUPABASE_ANON_KEY');
  });
  it('still treats an expired user token as "sign in again"', async () => {
    const res = await run(
      {},
      vi.fn(async () => reply({ code: 'PGRST301', message: 'JWT expired' }, 401)),
    ).promise;
    expect(res.status).toBe(401);
  });
  it('explains a hidden core schema', async () => {
    const res = await run(
      {},
      vi.fn(async () => reply({ code: 'PGRST106', message: 'Invalid schema: core' }, 406)),
    ).promise;
    expect(res.status).toBe(502);
    expect((await detailOf(res)).detail).toContain('Exposed schemas');
  });
  it('explains a missing database function', async () => {
    const res = await run(
      {},
      vi.fn(async () =>
        reply({ code: 'PGRST202', message: 'Could not find the function core.authorize_file' }, 404),
      ),
    ).promise;
    expect((await detailOf(res)).detail).toContain('migrations');
  });
  it('explains a Supabase address with no project behind it', async () => {
    const res = await run(
      {},
      vi.fn(async () => reply('not found', 404)),
    ).promise;
    const body = await detailOf(res);
    expect(body.error).toBe('Could not check access. Try again.');
    expect(body.detail).toContain('No Supabase project answers');
    expect(body.detail).toContain('proj.supabase.co');
  });
  it('explains an address that cannot be reached at all', async () => {
    const res = await run(
      {},
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    ).promise;
    expect(res.status).toBe(502);
    expect((await detailOf(res)).detail).toContain('could not connect to Supabase');
  });
  it('never puts the token or keys in any explanation', async () => {
    for (const status of [404, 406, 500]) {
      const res = await run(
        {},
        vi.fn(async () => reply({ message: 'x' }, status)),
      ).promise;
      expect(JSON.stringify(await res.json())).not.toMatch(/user-jwt|anon-key|AKIATEST/);
    }
  });

  describe('a bare 400 (what the school actually saw)', () => {
    it('shows Supabase’s own words when it sends plain text', async () => {
      const f = vi.fn(async () => new Response('Bad Request', { status: 400 }));
      const body = await detailOf(await run({}, f).promise);
      expect(body.detail).toContain('answered 400');
      expect(body.detail).toContain('(not JSON) Bad Request');
    });
    it('says so when the reply is empty', async () => {
      const f = vi.fn(async () => new Response(null, { status: 400 }));
      expect((await detailOf(await run({}, f).promise)).detail).toContain('(empty reply)');
    });
    it('reads Supabase’s other JSON shapes (msg, error_description)', async () => {
      const f = vi.fn(async () =>
        reply({ error_code: 'bad_jwt', msg: 'invalid JWT: token is malformed' }, 400),
      );
      const d = (await detailOf(await run({}, f).promise)).detail;
      expect(d).toContain('bad_jwt');
      expect(d).toContain('token is malformed');
    });
    it('then checks the Worker’s own key with a harmless public call, and says what it found', async () => {
      const f = vi.fn(async (input: Request | string, _init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.url;
        return url.includes('keep_alive')
          ? reply('"2026-12-09"', 200)
          : new Response('Bad Request', { status: 400 });
      });
      const d = (await detailOf(await run({}, f).promise)).detail;
      expect(d).toContain('address and key are accepted');
      const probe = f.mock.calls.find((c) => String(c[0]).includes('keep_alive'))!;
      const headers = (probe[1] as RequestInit).headers as Record<string, string>;
      expect(Object.keys(headers).sort()).toEqual(['Content-Type', 'apikey']); // only the Worker's own key: never the person's token
    });
    it('blames the key when even the public call is refused', async () => {
      const g = vi.fn(async (input: Request | string) => {
        const url = typeof input === 'string' ? input : input.url;
        return url.includes('keep_alive')
          ? new Response('Invalid API key', { status: 401 })
          : new Response('Bad Request', { status: 400 });
      });
      expect((await detailOf(await run({}, g).promise)).detail).toContain('SUPABASE_ANON_KEY is wrong');
    });
    it('does not crash if the check itself cannot connect', async () => {
      let n = 0;
      const f = vi.fn(async () => {
        n += 1;
        if (n === 1) return new Response('Bad Request', { status: 400 });
        throw new TypeError('fetch failed');
      });
      expect((await detailOf(await run({}, f).promise)).detail).toContain('could not reach Supabase');
    });
  });
});

describe('the Supabase key saved in the Worker', () => {
  const b64 = (o: unknown) =>
    btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const jwt = (role: string) =>
    `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role, iss: 'supabase', ref: 'abc' })}.c2lnbmF0dXJlLXRlc3QtMTIzNDU2`;
  const send = (
    key: string,
    fetchImpl = vi.fn(async (_i: Request | string, _init?: RequestInit) => reply(ok)),
  ) =>
    handleRequest(
      new Request('https://files.example/upload-url', {
        method: 'POST',
        headers: { Authorization: 'Bearer user-jwt', 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId: FILE }),
      }),
      { ...env, SUPABASE_ANON_KEY: key },
      fetchImpl as never,
    );

  it('recognises each kind of key by shape, and reports only its kind and length', () => {
    const anon = jwt('anon');
    expect(inspectKey(anon)).toMatchObject({ kind: 'anon-jwt', length: anon.length });
    expect(inspectKey(jwt('service_role')).kind).toBe('service-role-jwt');
    expect(inspectKey('sb_publishable_AbC123_x-y').kind).toBe('publishable');
    expect(inspectKey('sb_secret_abcdef').kind).toBe('secret-key');
    expect(inspectKey('hello world').kind).toBe('unrecognised');
    expect(inspectKey(undefined).length).toBe(0);
    for (const k of [anon, jwt('service_role'), 'sb_secret_abcdef'])
      expect(inspectKey(k).summary).not.toContain(k.slice(10, 30));
  });
  it('cleans the usual paste mistakes before using the key', () => {
    const anon = jwt('anon');
    for (const messy of [`  ${anon}\r\n`, `"${anon}"`, `'${anon}'`, ` "${anon}" \n`])
      expect(inspectKey(messy).cleaned).toBe(anon);
  });
  it('sends the cleaned key to Supabase, not the messy one', async () => {
    const anon = jwt('anon');
    const f = vi.fn(async (_i: Request | string, _init?: RequestInit) => reply(ok));
    await send(`"${anon}"\n`, f);
    const headers = (f.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(headers.apikey).toBe(anon);
  });
  it('refuses to run with a service_role or secret key, and never prints it', async () => {
    for (const key of [jwt('service_role'), 'sb_secret_abcdefghijklmnop']) {
      const f = vi.fn(async (_i: Request | string, _init?: RequestInit) => reply(ok));
      const res = await send(key, f);
      const text = JSON.stringify(await res.json());
      expect(res.status).toBe(500);
      expect(text).toMatch(/SERVICE_ROLE|SECRET/);
      expect(text).toContain('anon public key');
      expect(text).not.toContain(key.slice(8, 30));
      expect(f).not.toHaveBeenCalled();
    }
  });
  it('tells IT Admin what kind of key is saved when Supabase gives an empty 400', async () => {
    const f = vi.fn(async (_i: Request | string, _init?: RequestInit) => new Response(null, { status: 400 }));
    const res = await send('not-a-key!!', f);
    const body = (await res.json()) as { detail: string };
    expect(body.detail).toContain('(empty reply)');
    expect(body.detail).toContain('text that is not a Supabase key of 11 characters');
    expect(body.detail).not.toContain('not-a-key');
  });
  it('a key pasted twice is spotted by its length', async () => {
    const anon = jwt('anon');
    const f = vi.fn(async (_i: Request | string, _init?: RequestInit) => new Response(null, { status: 400 }));
    const body = (await (await send(anon + anon, f)).json()) as { detail: string };
    expect(body.detail).toContain(`of ${(anon + anon).length} characters`);
  });
});
