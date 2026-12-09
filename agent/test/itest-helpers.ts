// Shared by the integration tests: real PostgreSQL + real PostgREST (JWT checked, Row Level Security on).
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { AgentConfig } from '../src/config';
import { SupabaseCloud } from '../src/cloud';
import { silentLogger } from '../src/log';
import { jwtFor, mintJwt } from '../../scripts/integration/harness';

export const DB = process.env.DATABASE_URL as string;
export const psql = (sql: string): string =>
  execFileSync('psql', [DB, '-tAq', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' }).trim();

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until<T>(
  fn: () => Promise<T | false | null | undefined> | T | false | null | undefined,
  ms = 10_000,
  what = 'condition',
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await wait(50);
  }
}

export function clientFor(url: string, token: string): SupabaseClient {
  return createClient(url, 'anon-placeholder', {
    accessToken: async () => token,
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
export const adminClient = (url: string) => clientFor(url, jwtFor('admin'));
export const teacherClient = (url: string) => clientFor(url, jwtFor('teacherA'));
/** What the Edge Functions use: the service role. */
export const serviceClient = (url: string) =>
  clientFor(url, mintJwt('00000000-0000-4000-8000-0000000000ff', { role: 'service_role' }));

export const branchId = (code: string) => psql(`select id from core.branches where code = '${code}'`);

export type Paired = { agentId: string; userId: string; branchId: string; name: string };

/** The real pairing path: IT Admin creates the agent, the Edge Function redeems the code and finishes it. */
export async function pairAgent(url: string, baseName: string, branchCode = 'B1'): Promise<Paired> {
  const name = `${baseName} ${randomUUID().slice(0, 4)}`; // unique, so the suite can be rerun on the same database
  const bId = branchId(branchCode);
  const created = await adminClient(url)
    .schema('core')
    .rpc('create_agent', { p_branch_id: bId, p_name: name });
  if (created.error) throw new Error(`create_agent: ${created.error.message}`);
  const svc = serviceClient(url).schema('core');
  const redeemed = await svc.rpc('agent_redeem_pairing', { p_code: created.data.pairing_code });
  if (redeemed.error || !redeemed.data) throw new Error('redeem failed');
  const userId = randomUUID();
  psql(
    `insert into auth.users (id, email) values ('${userId}', 'agent-${redeemed.data.agent_id}@agents.nkps.in')`,
  );
  const done = await svc.rpc('agent_complete_registration', {
    p_agent_id: redeemed.data.agent_id,
    p_auth_user_id: userId,
    p_hostname: `${name}-PC`,
    p_version: '0.0.1',
    p_capabilities: ['ping'],
  });
  if (done.error) throw new Error(`complete: ${done.error.message}`);
  return { agentId: redeemed.data.agent_id, userId, branchId: bId, name };
}

export const configFor = (url: string): AgentConfig => ({
  supabaseUrl: url,
  supabaseAnonKey: 'anon-placeholder',
  releaseBaseUrl: null,
  logLevel: 'info',
});

/** A SupabaseCloud for a paired agent whose "sign-in" mints a token the way Supabase Auth would. */
export function cloudFor(
  url: string,
  p: Paired,
  opts: {
    fetchFn?: typeof fetch;
    tokenSeconds?: number;
    /** lifetime of the nth token (1-based); negative = already expired */ tokenSecondsFor?: (
      n: number,
    ) => number;
    claimedSeconds?: number;
    onAuth?: () => void;
  } = {},
) {
  let n = 0;
  return new SupabaseCloud(
    configFor(url),
    async () => {
      opts.onAuth?.();
      n += 1;
      return {
        accessToken: mintJwt(p.userId, {
          expiresInSeconds: opts.tokenSecondsFor ? opts.tokenSecondsFor(n) : (opts.tokenSeconds ?? 3600),
        }),
        expiresAt: Math.floor(Date.now() / 1000) + (opts.claimedSeconds ?? opts.tokenSeconds ?? 3600),
        agentId: p.agentId,
        branchId: p.branchId,
      };
    },
    silentLogger,
    undefined,
    opts.fetchFn,
  );
}

export const jobRow = (id: string) => {
  const r = psql(`select row_to_json(j) from core.agent_jobs j where id = '${id}'`);
  return JSON.parse(r) as {
    status: string;
    attempts: number;
    error: string | null;
    result: Record<string, unknown> | null;
    agent_id: string | null;
    run_after: string;
    cancel_requested: boolean;
  };
};
export const enqueue = (
  branch: string,
  type: string,
  payload = '{}',
  target = 'null',
  timeout = 'null',
  max = 'null',
) =>
  psql(
    `select core.enqueue_agent_job('${branch}', '${type}', '${payload}'::jsonb, ${target === 'null' ? 'null' : `'${target}'`}, ${timeout}, ${max})`,
  );
