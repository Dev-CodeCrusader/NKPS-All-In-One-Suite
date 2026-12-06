// Test harness for the integration tests: real PostgREST in front of the real database, with JWT checking and RLS.
// A small gateway maps /rest/v1/* to PostgREST's root, the same way Supabase's API gateway does.
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export const POSTGREST_URL = process.env.POSTGREST_URL ?? 'http://127.0.0.1:3001';
export const JWT_SECRET = process.env.JWT_SECRET ?? 'integration-test-secret-at-least-32-characters-long';

export const USERS = {
  admin: '00000000-0000-4000-8000-000000000001',
  both: '00000000-0000-4000-8000-000000000002',
  teacherA: '00000000-0000-4000-8000-000000000003',
  teacherB: '00000000-0000-4000-8000-000000000004',
  visitor: '00000000-0000-4000-8000-000000000005',
} as const;
export type UserName = keyof typeof USERS;

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

/** A Supabase-style access token (HS256) for a person. `expiresInSeconds` can be negative to make an expired one. */
export function mintJwt(
  sub: string,
  opts: { role?: string; expiresInSeconds?: number; secret?: string } = {},
): string {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, role: opts.role ?? 'authenticated', aud: 'authenticated', iat: now, exp: now + (opts.expiresInSeconds ?? 3600) })}`;
  return `${body}.${createHmac('sha256', opts.secret ?? JWT_SECRET)
    .update(body)
    .digest('base64url')}`;
}
export const jwtFor = (user: UserName) => mintJwt(USERS[user]);

export async function startGateway(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const path = (req.url ?? '/').replace(/^\/rest\/v1/, '') || '/';
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (['host', 'connection', 'content-length', 'accept-encoding'].includes(k) || v === undefined)
          continue;
        headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      }
      const body =
        chunks.length && !['GET', 'HEAD'].includes(req.method ?? 'GET') ? Buffer.concat(chunks) : undefined;
      const upstream = await fetch(POSTGREST_URL + path, { method: req.method, headers, body });
      const out: Record<string, string> = {};
      upstream.headers.forEach((v, k) => {
        if (!['transfer-encoding', 'connection', 'content-encoding', 'content-length'].includes(k))
          out[k] = v;
      });
      res.writeHead(upstream.status, out);
      res.end(Buffer.from(await upstream.arrayBuffer()));
    } catch (e) {
      res.writeHead(502);
      res.end(String(e));
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) };
}
