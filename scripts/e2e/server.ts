// Local stand-in for the production setup: the built app (with the CSP from .htaccess) + PostgREST proxy +
// a fake Supabase sign-in (GoTrue is not run here) + the REAL files Worker. R2 is simulated by the browser rig.
import { createServer, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleRequest, type Env } from '../../workers/files/src/handler';
import { mintJwt, POSTGREST_URL, USERS } from '../integration/harness';

export const PORT = 4173;
export const ORIGIN = `http://127.0.0.1:${PORT}`;
export const r2Objects = new Map<string, number>();
const emails: Record<string, string> = Object.fromEntries(
  Object.entries(USERS).map(([k, id]) => [
    k === 'teacherA' ? 'teacher.a@test.nkps' : k === 'teacherB' ? 'teacher.b@test.nkps' : `${k}@test.nkps`,
    id,
  ]),
);
const passwords = new Map<string, string>(); // user id -> current password
const csp = /Header always set Content-Security-Policy "([^"]+)"/.exec(
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../apps/web/public/.htaccess'), 'utf8'),
)![1]!;
const mime: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json',
};
const workerEnv: Env = {
  SUPABASE_URL: ORIGIN,
  SUPABASE_ANON_KEY: 'anon',
  R2_ACCOUNT_ID: 'acct',
  R2_ACCESS_KEY_ID: 'AKIATEST',
  R2_SECRET_ACCESS_KEY: 'secret',
};

const sessionFor = (sub: string) => {
  const email = Object.entries(emails).find(([, id]) => id === sub)![0];
  const exp = 3600;
  return {
    access_token: mintJwt(sub, { expiresInSeconds: exp }),
    token_type: 'bearer',
    expires_in: exp,
    expires_at: Math.floor(Date.now() / 1000) + exp,
    refresh_token: `r-${sub}`,
    user: {
      id: sub,
      aud: 'authenticated',
      role: 'authenticated',
      email,
      app_metadata: {},
      user_metadata: {},
      created_at: '2026-01-01T00:00:00Z',
    },
  };
};
const subOf = (auth?: string) =>
  JSON.parse(Buffer.from((auth ?? '').replace('Bearer ', '').split('.')[1]!, 'base64url').toString())
    .sub as string;

export function startServer(distDir: string) {
  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', ORIGIN);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    try {
      if (url.pathname === '/auth/v1/token') {
        const grant = url.searchParams.get('grant_type');
        const b = JSON.parse(body.toString() || '{}');
        if (grant === 'password') {
          const id = emails[String(b.email).toLowerCase()];
          if (!id || (passwords.get(id) ?? 'Test-Password-123') !== b.password)
            return json(res, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
          return json(res, 200, sessionFor(id));
        }
        if (grant === 'refresh_token') return json(res, 200, sessionFor(String(b.refresh_token).slice(2)));
      }
      if (url.pathname === '/auth/v1/user') {
        const sub = subOf(req.headers.authorization);
        if (req.method === 'PUT') passwords.set(sub, JSON.parse(body.toString()).password);
        return json(res, 200, sessionFor(sub).user);
      }
      if (url.pathname === '/auth/v1/logout') {
        res.writeHead(204);
        return res.end();
      }
      if (url.pathname.startsWith('/rest/v1')) {
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers))
          if (v && !['host', 'connection', 'content-length', 'accept-encoding'].includes(k))
            headers.set(k, String(v));
        const up = await fetch(POSTGREST_URL + url.pathname.replace('/rest/v1', '') + url.search, {
          method: req.method,
          headers,
          body: ['GET', 'HEAD'].includes(req.method!) ? undefined : body,
        });
        const out: Record<string, string> = {};
        up.headers.forEach((v, k) => {
          if (!['transfer-encoding', 'connection', 'content-encoding', 'content-length'].includes(k))
            out[k] = v;
        });
        res.writeHead(up.status, out);
        return res.end(Buffer.from(await up.arrayBuffer()));
      }
      if (url.pathname.startsWith('/files/')) {
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers))
          if (v && !['host', 'connection', 'content-length'].includes(k)) headers.set(k, String(v));
        const r = await handleRequest(
          new Request(ORIGIN + url.pathname.replace('/files', '') + url.search, {
            method: req.method,
            headers,
            body: ['GET', 'HEAD', 'OPTIONS'].includes(req.method!) ? undefined : body,
          }),
          workerEnv,
          (async (input: Request | string, init?: RequestInit) => {
            const rq = typeof input === 'string' ? new Request(input, init) : input;
            if (new URL(rq.url).hostname.endsWith('r2.cloudflarestorage.com')) {
              const size = r2Objects.get(new URL(rq.url).pathname.slice(1));
              return size === undefined
                ? new Response(null, { status: 404 })
                : new Response(null, { status: 200, headers: { 'Content-Length': String(size) } });
            }
            return fetch(rq, init);
          }) as never,
        );
        const out: Record<string, string> = {};
        r.headers.forEach((v, k) => (out[k] = v));
        res.writeHead(r.status, out);
        return res.end(Buffer.from(await r.arrayBuffer()));
      }
      // static files with the same rules as .htaccess
      let file = join(distDir, decodeURIComponent(url.pathname));
      if (!existsSync(file) || statSync(file).isDirectory()) {
        if (/\.[A-Za-z0-9]{1,6}$/.test(url.pathname)) {
          res.writeHead(404);
          return res.end('not found');
        }
        file = join(distDir, 'index.html');
      }
      const noCache = /(index\.html|sw\.js|manifest\.webmanifest)$/.test(file);
      res.writeHead(200, {
        'Content-Type': mime[extname(file)] ?? 'application/octet-stream',
        'Content-Security-Policy': csp,
        'Cache-Control': noCache ? 'no-store' : 'public, max-age=3600',
      });
      res.end(readFileSync(file));
    } catch (e) {
      res.writeHead(500);
      res.end(String(e));
    }
  });
  return new Promise<{ close: () => void }>((r) =>
    server.listen(PORT, '127.0.0.1', () => r({ close: () => server.close() })),
  );
}
