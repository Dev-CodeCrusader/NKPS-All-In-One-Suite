// The Local agents screen's REAL data code (api.ts) through supabase-js against REAL PostgREST + PostgreSQL (RLS on).
// Run with scripts/db/integration.sh
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { isValidPairingCode } from '@nkps/shared';
import { jwtFor, mintJwt, startGateway, type UserName } from '../../../../scripts/integration/harness';

const state = vi.hoisted(() => ({ client: null as unknown as SupabaseClient }));
vi.mock('../lib/supabase', () => ({
  core: () => state.client.schema('core'),
  supabase: new Proxy({}, { get: (_t, k) => (state.client as never)[k] }),
}));

import * as api from '../modules/core/api';
import { friendlyError } from '../lib/errors';
import { agentState } from '@nkps/shared';

let gateway: Awaited<ReturnType<typeof startGateway>>;
const DB = process.env.DATABASE_URL as string;
const psql = (sql: string) =>
  execFileSync('psql', [DB, '-tAq', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' }).trim();
const as = (user: UserName) => {
  state.client = createClient(gateway.url, 'anon-placeholder', {
    accessToken: async () => jwtFor(user),
    auth: { persistSession: false, autoRefreshToken: false },
  });
};
const b1 = () => psql(`select id from core.branches where code = 'B1'`);
const b2 = () => psql(`select id from core.branches where code = 'B2'`);
const uniq = (n: string) => `${n} ${randomUUID().slice(0, 4)}`;

/** What the agent-register function does after IT Admin hands out a code. */
async function activate(code: string) {
  const svc = createClient(gateway.url, 'anon-placeholder', {
    accessToken: async () => mintJwt('00000000-0000-4000-8000-0000000000ff', { role: 'service_role' }),
    auth: { persistSession: false, autoRefreshToken: false },
  }).schema('core');
  const r = await svc.rpc('agent_redeem_pairing', { p_code: code });
  const userId = randomUUID();
  psql(`insert into auth.users (id, email) values ('${userId}', 'agent-${r.data.agent_id}@agents.nkps.in')`);
  await svc.rpc('agent_complete_registration', {
    p_agent_id: r.data.agent_id,
    p_auth_user_id: userId,
    p_hostname: 'FRONT-PC',
    p_version: '1.0.0',
    p_capabilities: ['ping'],
  });
  return r.data.agent_id as string;
}

beforeAll(async () => {
  gateway = await startGateway();
});
afterAll(async () => {
  await gateway.close();
});

describe('Local agents screen: data layer', () => {
  it('IT Admin adds an agent and gets a one-time pairing code', async () => {
    as('admin');
    const name = uniq('Front office');
    const made = await api.createAgent(await b1(), name);
    expect(isValidPairingCode(made.pairing_code)).toBe(true);
    expect(new Date(made.expires_at).getTime()).toBeGreaterThan(Date.now());
    const row = (await api.listAgents()).find((a) => a.id === made.agent_id)!;
    expect(row).toMatchObject({ name, status: 'pending', version: null });
    expect(agentState(row)).toBe('waiting');
    expect(row.pairing_expires_at).not.toBeNull();
    expect(JSON.stringify(row)).not.toContain(made.pairing_code);
  });

  it('a new code replaces the old one (only the newest works)', async () => {
    as('admin');
    const made = await api.createAgent(await b1(), uniq('Staff room'));
    const again = await api.newPairingCode(made.agent_id);
    expect(again.pairing_code).not.toBe(made.pairing_code);
    expect(
      psql(
        `select count(*) from core.agent_pairing_codes where agent_id = '${made.agent_id}' and used_at is null and deleted_at is null`,
      ),
    ).toBe('1');
  });

  it('shows plain messages for a duplicate name and for pinging an agent that is not paired', async () => {
    as('admin');
    const name = uniq('Library');
    const made = await api.createAgent(await b1(), name);
    await expect(api.createAgent(await b1(), name)).rejects.toSatisfy(
      (e) => friendlyError(e) === 'That already exists.',
    );
    await expect(api.sendPing(made.agent_id)).rejects.toSatisfy(
      (e) => friendlyError(e) === 'Only a paired agent can be pinged.',
    );
  });

  it('a paired agent shows Online; ping, jobs list and cancel work', async () => {
    as('admin');
    const made = await api.createAgent(await b1(), uniq('Office PC'));
    const id = await activate(made.pairing_code);
    const row = (await api.listAgents()).find((a) => a.id === id)!;
    expect(agentState(row)).toBe('online');
    expect(row).toMatchObject({ version: '1.0.0', hostname: 'FRONT-PC', capabilities: ['ping'] });

    const jobId = await api.sendPing(id);
    expect((await api.getAgentJob(jobId))?.status).toBe('queued');
    const jobs = await api.listAgentJobs(id);
    expect(jobs.map((j) => j.id)).toContain(jobId);
    expect(await api.cancelAgentJob(jobId)).toBe('cancelled');
    expect((await api.getAgentJob(jobId))?.status).toBe('cancelled');
    await expect(api.cancelAgentJob(jobId)).rejects.toSatisfy(
      (e) => friendlyError(e) === 'This job has already finished.',
    );
  });

  it('revoking shows the agent as Revoked and cancels the work meant for it', async () => {
    as('admin');
    const made = await api.createAgent(await b1(), uniq('Old PC'));
    const id = await activate(made.pairing_code);
    const jobId = await api.sendPing(id);
    await api.revokeAgent(id);
    const row = (await api.listAgents()).find((a) => a.id === id)!;
    expect(agentState(row)).toBe('revoked');
    expect((await api.getAgentJob(jobId))?.status).toBe('cancelled');
    await expect(api.sendPing(id)).rejects.toBeTruthy();
  });

  it('staff without the permission see nothing and are told they are not allowed', async () => {
    as('admin');
    const made = await api.createAgent(await b1(), uniq('Hidden PC'));
    await activate(made.pairing_code);
    for (const who of ['teacherA', 'teacherB', 'both', 'visitor'] as const) {
      as(who);
      expect(await api.listAgents(), who).toEqual([]);
      await expect(api.createAgent(await b1(), uniq('Nope'))).rejects.toSatisfy(
        (e) => friendlyError(e) === 'You’re not allowed to do that.',
      );
    }
  });

  it('a per-branch grant of the view permission shows that branch’s agents only, and does not allow changes', async () => {
    as('admin');
    const one = await api.createAgent(await b1(), uniq('Branch one PC'));
    const two = await api.createAgent(await b2(), uniq('Branch two PC'));
    const staff = psql(`select id from core.staff where email = 'both@test.nkps'`);
    const perm = psql(`select id from core.permissions where key = 'core.agents.view'`);
    psql(
      `insert into core.user_permissions (staff_id, permission_id, branch_id, reason) values ('${staff}', '${perm}', '${await b1()}', 'test')`,
    );
    as('both'); // a teacher in both branches, now allowed to view agents in branch 1 only
    const ids = (await api.listAgents()).map((a) => a.id);
    expect(ids).toContain(one.agent_id);
    expect(ids).not.toContain(two.agent_id);
    await expect(api.revokeAgent(one.agent_id)).rejects.toSatisfy(
      (e) => friendlyError(e) === 'You’re not allowed to do that.',
    );
    await expect(api.newPairingCode(one.agent_id)).rejects.toBeTruthy();
  });
});
