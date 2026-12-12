import { AwsClient } from 'aws4fetch';

export interface Env {
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  R2_ACCOUNT_ID: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;
  ALLOWED_ORIGINS?: string;
}

type FetchLike = (input: Request | string, init?: RequestInit) => Promise<Response>;

type Authorization = {
  allowed: boolean;
  reason?: string;
  bucket?: string;
  r2_key?: string;
  storage_tier?: 'hot' | 'archive';
  mime?: string;
  size_bytes?: number;
  ttl_seconds?: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_ORIGINS = ['https://suite.nkps.in', 'http://localhost:5173'];

function corsFor(request: Request, env: Env): Record<string, string> {
  const allowed = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const list = allowed.length ? allowed : DEFAULT_ORIGINS;
  const origin = request.headers.get('Origin');
  return {
    'Access-Control-Allow-Origin': origin && list.includes(origin) ? origin : (list[0] ?? ''),
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Max-Age': '3600',
    Vary: 'Origin',
  };
}

function json(body: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

/** Link lifetime is decided by the database (setting files.signed_url_seconds) and always kept within 60 to 120 s. */
export function clampTtl(seconds: unknown): number {
  const n = typeof seconds === 'number' && Number.isFinite(seconds) ? Math.round(seconds) : 90;
  return Math.max(60, Math.min(120, n));
}

async function rpc(
  env: Env,
  fetchImpl: FetchLike,
  token: string,
  fn: string,
  args: Record<string, unknown>,
): Promise<Response> {
  return fetchImpl(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: inspectKey(env.SUPABASE_ANON_KEY).cleaned,
      Authorization: `Bearer ${token}`, // the USER's token: RLS and permissions decide
      'Content-Type': 'application/json',
      'Content-Profile': 'core',
    },
    body: JSON.stringify(args),
  });
}

function objectUrl(env: Env, bucket: string, key: string): URL {
  return new URL(
    `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`,
  );
}

function awsClient(env: Env): AwsClient {
  return new AwsClient({
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    service: 's3',
    region: 'auto',
  });
}

async function presign(
  env: Env,
  method: 'GET' | 'PUT',
  auth: Authorization,
  headers: Record<string, string> = {},
  extra: Record<string, string> = {},
): Promise<string> {
  const ttl = clampTtl(auth.ttl_seconds);
  const url = objectUrl(env, auth.bucket as string, auth.r2_key as string);
  url.searchParams.set('X-Amz-Expires', String(ttl));
  for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, v);
  const signed = await awsClient(env).sign(new Request(url, { method, headers }), {
    aws: { signQuery: true },
  });
  return signed.url;
}

export type KeyKind = 'anon-jwt' | 'service-role-jwt' | 'publishable' | 'secret-key' | 'unrecognised';

/**
 * Looks at the saved Supabase key and says what KIND it is and how long, never what it says. Also cleans the usual
 * paste mistakes (spaces, line breaks, quote marks around the key).
 */
export function inspectKey(raw: string | undefined): {
  kind: KeyKind;
  length: number;
  cleaned: string;
  summary: string;
} {
  const cleaned = (raw ?? '')
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .trim();
  const length = cleaned.length;
  const done = (kind: KeyKind, what: string) => ({
    kind,
    length,
    cleaned,
    summary: `${what} of ${length} characters`,
  });
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(cleaned)) return done('publishable', 'a publishable key');
  if (/^sb_secret_/.test(cleaned)) return done('secret-key', 'a SECRET key');
  const parts = cleaned.split('.');
  if (parts.length === 3 && parts.every((p) => /^[A-Za-z0-9_-]+$/.test(p))) {
    try {
      const json = JSON.parse(atob((parts[1] as string).replace(/-/g, '+').replace(/_/g, '/'))) as {
        role?: string;
      };
      if (json.role === 'anon') return done('anon-jwt', 'an anon (legacy JWT) key');
      if (json.role === 'service_role') return done('service-role-jwt', 'a SERVICE_ROLE key');
      return done('unrecognised', `a JWT with role “${String(json.role).slice(0, 20)}”`);
    } catch {
      return done('unrecognised', 'text shaped like a JWT that cannot be read');
    }
  }
  return done('unrecognised', 'text that is not a Supabase key');
}

/** A harmless call that needs only the Worker's own key: is the address right and is SUPABASE_ANON_KEY accepted? */
async function keyCheck(env: Env, fetchImpl: FetchLike): Promise<number> {
  const res = await fetchImpl(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/keep_alive`, {
    method: 'POST',
    headers: { apikey: inspectKey(env.SUPABASE_ANON_KEY).cleaned, 'Content-Type': 'application/json' },
    body: '{}',
  });
  return res.status;
}

/** Setup mistakes IT Admin can fix, named by setting (never by value). Null when everything needed is present. */
export function configProblem(env: Env): string | null {
  const required = [
    'SUPABASE_URL',
    'SUPABASE_ANON_KEY',
    'R2_ACCOUNT_ID',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
  ] as const;
  const missing = required.filter((k) => !env[k]);
  if (missing.length) {
    return `These Worker settings are missing: ${missing.join(', ')}. Add each secret with: wrangler secret put NAME`;
  }
  if (/YOUR-PROJECT-REF/i.test(env.SUPABASE_URL)) {
    return 'SUPABASE_URL in workers/files/wrangler.toml is still the placeholder. Put your real Supabase Project URL there, then run: wrangler deploy';
  }
  const key = inspectKey(env.SUPABASE_ANON_KEY);
  if (key.kind === 'service-role-jwt' || key.kind === 'secret-key') {
    return `SUPABASE_ANON_KEY holds ${key.summary}. That key bypasses all security and must never be in the Worker. Save the anon public key instead: wrangler secret put SUPABASE_ANON_KEY`;
  }
  return null;
}

/** What Supabase said, in one short safe line: its own words where it sent JSON, or a trimmed snippet of plain text. */
async function upstreamWords(res: Response): Promise<{ code?: string; message?: string }> {
  const text = await res.text().catch(() => '');
  try {
    const body = JSON.parse(text) as Record<string, unknown>;
    const pick = (...keys: string[]) => {
      for (const k of keys) if (typeof body[k] === 'string' && body[k]) return String(body[k]).slice(0, 160);
      return undefined;
    };
    const code =
      pick('code', 'error_code') ?? (typeof body.code === 'number' ? String(body.code) : undefined);
    const message = pick('message', 'msg', 'error_description', 'error', 'hint');
    if (code || message) return { code, message };
  } catch {
    /* not JSON */
  }
  const plain = text
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  return { message: plain ? `(not JSON) ${plain}` : '(empty reply)' };
}

/**
 * Turn a Supabase error answer into one short technical line with the likely fix. Contains no keys or tokens.
 * A second, harmless call to the public keep_alive function tells us whether the address and key work at all.
 */
export async function describeUpstream(
  res: Response,
  host: string,
  probe?: () => Promise<number | null>,
  keyInfo?: string,
): Promise<string> {
  const { code, message } = await upstreamWords(res);
  const said = `Supabase (${host}) answered ${res.status}${code ? ` ${code}` : ''}${message ? `: ${message}` : ''}.`;
  let hint = '';
  if (code === 'PGRST106' || res.status === 406) {
    hint = ' The core schema is not exposed. In Supabase: Project Settings, API, Exposed schemas, add core.';
  } else if (code === 'PGRST202') {
    hint = ' The database function is missing. Apply the database migrations (0005_file_service.sql).';
  } else if (res.status === 404 && !code) {
    hint =
      ' No Supabase project answers at that address. Check SUPABASE_URL in wrangler.toml, then run: wrangler deploy';
  }
  let keyNote = '';
  if (probe && !hint) {
    const status = await probe().catch(() => null);
    keyNote =
      status === null
        ? ' Key check: could not reach Supabase.'
        : status === 200
          ? ' Key check: the Worker’s address and key are accepted, so the problem is in the permission call itself.'
          : ` Key check: a simple public call with the Worker’s key answered ${status}, so the address or SUPABASE_ANON_KEY is wrong.`;
  }
  return `${said}${hint}${keyNote}${keyInfo ? ` The key saved in the Worker is ${keyInfo}.` : ''}`;
}

const SET_UP_WRONG = 'The file service is not set up correctly. IT Admin: see the technical detail.';

export async function handleRequest(
  request: Request,
  env: Env,
  fetchImpl: FetchLike = fetch,
): Promise<Response> {
  const cors = corsFor(request, env);
  const url = new URL(request.url);

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  const route =
    url.pathname === '/upload-url'
      ? 'upload'
      : url.pathname === '/confirm-upload'
        ? 'confirm'
        : url.pathname.startsWith('/download-url/')
          ? 'download'
          : null;
  if (!route) return json({ error: 'Not found.' }, 404, cors);
  if (route === 'download' ? request.method !== 'GET' : request.method !== 'POST') {
    return json({ error: 'Method not allowed.' }, 405, cors);
  }

  const bearer = request.headers.get('Authorization') ?? '';
  const token = bearer.startsWith('Bearer ') ? bearer.slice(7).trim() : '';
  if (!token) return json({ error: 'Please sign in.' }, 401, cors);

  const problem = configProblem(env);
  if (problem) return json({ error: SET_UP_WRONG, detail: problem }, 500, cors);
  const supabaseHost = new URL(env.SUPABASE_URL).host;

  let fileId = '';
  if (route === 'download') {
    fileId = decodeURIComponent(url.pathname.slice('/download-url/'.length));
  } else {
    try {
      const body = (await request.json()) as { fileId?: unknown };
      fileId = typeof body.fileId === 'string' ? body.fileId : '';
    } catch {
      return json({ error: 'Send the file id as JSON.' }, 400, cors);
    }
  }
  if (!UUID.test(fileId)) return json({ error: 'That file id is not valid.' }, 400, cors);

  // Ask the database. Same answer whether the file is missing or merely forbidden.
  const action = route === 'download' ? 'download' : 'upload';
  let authRes: Response;
  try {
    authRes = await rpc(env, fetchImpl, token, 'authorize_file', { p_file_id: fileId, p_action: action });
  } catch {
    return json(
      {
        error: 'Could not check access. Try again.',
        detail: `The Worker could not connect to Supabase at ${supabaseHost}. Check SUPABASE_URL in wrangler.toml.`,
      },
      502,
      cors,
    );
  }
  if (authRes.status === 401) {
    const text = await authRes.clone().text();
    if (/api key/i.test(text)) {
      return json(
        {
          error: SET_UP_WRONG,
          detail:
            'Supabase rejected the Worker’s API key. Re-save SUPABASE_ANON_KEY (the anon public key) with: wrangler secret put SUPABASE_ANON_KEY',
        },
        500,
        cors,
      );
    }
    return json({ error: 'Please sign in again.' }, 401, cors);
  }
  if (!authRes.ok) {
    return json(
      {
        error: 'Could not check access. Try again.',
        detail: await describeUpstream(
          authRes,
          supabaseHost,
          () => keyCheck(env, fetchImpl),
          inspectKey(env.SUPABASE_ANON_KEY).summary,
        ),
      },
      502,
      cors,
    );
  }
  const auth = (await authRes.json()) as Authorization;
  if (!auth.allowed || !auth.bucket || !auth.r2_key) {
    return json({ error: 'You are not allowed to open this file.' }, 403, cors);
  }

  if (route === 'download') {
    if (auth.storage_tier === 'archive') {
      return json(
        { error: 'This file is in the archive. Retrieval from the archive is not available yet.' },
        409,
        cors,
      );
    }
    const link = await presign(env, 'GET', auth, {}, auth.mime ? { 'response-content-type': auth.mime } : {});
    return json({ url: link, expiresIn: clampTtl(auth.ttl_seconds) }, 200, cors);
  }

  if (route === 'upload') {
    // The Content-Type is sent for tidy object metadata. It is not part of the signature (aws4fetch cannot sign it);
    // downloads always force the type recorded in the database, and the real size is verified at confirm time.
    const headers = { 'Content-Type': auth.mime ?? 'application/octet-stream' };
    const link = await presign(env, 'PUT', auth, headers);
    return json({ url: link, method: 'PUT', headers, expiresIn: clampTtl(auth.ttl_seconds) }, 200, cors);
  }

  // confirm: check the real object in R2, then let the database mark the file ready.
  const head = await awsClient(env).sign(
    new Request(objectUrl(env, auth.bucket, auth.r2_key), { method: 'HEAD' }),
  );
  const headRes = await fetchImpl(head);
  if (headRes.status === 404)
    return json({ error: 'The upload did not arrive. Please try again.' }, 409, cors);
  if (!headRes.ok) return json({ error: 'Could not check the upload. Try again.' }, 502, cors);
  const actual = Number(headRes.headers.get('Content-Length'));
  if (!Number.isFinite(actual) || actual <= 0)
    return json({ error: 'Could not read the uploaded size.' }, 502, cors);

  const confirmRes = await rpc(env, fetchImpl, token, 'confirm_file_upload', {
    p_file_id: fileId,
    p_actual_size: actual,
  });
  if (confirmRes.status === 401) return json({ error: 'Please sign in again.' }, 401, cors);
  if (!confirmRes.ok)
    return json({ error: 'The uploaded file does not match what was expected.' }, 422, cors);
  return json({ ok: true, fileId, sizeBytes: actual }, 200, cors);
}
