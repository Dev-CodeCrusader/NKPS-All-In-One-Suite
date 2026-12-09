// The agent's REAL code (cloud client, runner, loops) against REAL PostgreSQL + PostgREST with JWT checking and RLS.
// Realtime and the Edge Functions are not part of this file (see e2e.itest.ts for the second and the notes for the first).
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Agent } from '../src/agent';
import { PermanentError } from '../src/errors';
import { silentLogger } from '../src/log';
import { HandlerRegistry } from '../src/registry';
import { registerBuiltInHandlers } from '../src/handlers';
import { startGateway } from '../../scripts/integration/harness';
import {
  adminClient,
  branchId,
  cloudFor,
  enqueue,
  jobRow,
  pairAgent,
  psql,
  serviceClient,
  teacherClient,
  until,
  wait,
  type Paired,
} from './itest-helpers';

let url = '';
let gateway: Awaited<ReturnType<typeof startGateway>>;
const agents: Agent[] = [];
const core = () => adminClient(url).schema('core');

beforeAll(async () => {
  gateway = await startGateway();
  url = gateway.url;
  // Settings live in the database: run the loops 30x faster than production for these tests (poll 1 s, beat 2 s).
  psql(`update core.settings set value = '1'::jsonb where key = 'agent.poll_seconds'`);
  psql(`update core.settings set value = '2'::jsonb where key = 'agent.heartbeat_seconds'`);
});
afterAll(async () => {
  await Promise.all(agents.map((a) => a.stop(100)));
  await gateway.close();
});
afterEach(async () => {
  await Promise.all(agents.splice(0).map((a) => a.stop(100)));
});

function startAgent(
  p: Paired,
  register: (r: HandlerRegistry) => void = (r) => registerBuiltInHandlers(r),
  cloudOpts: Parameters<typeof cloudFor>[2] = {},
  agentOpts = {},
) {
  const registry = new HandlerRegistry();
  register(registry);
  const agent = new Agent({
    cloud: cloudFor(url, p, cloudOpts),
    registry,
    log: silentLogger,
    version: '1.0.0-test',
    dataDir: '/tmp',
    msPerSecond: 1000,
    runner: { cancelPollMs: 100, timeoutMarginMs: 0 },
    ...agentOpts,
  });
  agents.push(agent);
  void agent.run();
  return agent;
}
const status = (jobId: string, want: string[]) =>
  until(
    () => (want.includes(jobRow(jobId).status) ? jobRow(jobId) : false),
    15_000,
    `job ${jobId} to become ${want.join('/')}`,
  );

describe('pairing through the real database functions', () => {
  it('creates, redeems and activates an agent; the code works once', async () => {
    const p = await pairAgent(url, 'Pairing test');
    const row = psql(
      `select status || ',' || (auth_user_id is not null) from core.agents where id = '${p.agentId}'`,
    );
    expect(row).toBe('active,true');
    const again = await serviceClient(url)
      .schema('core')
      .rpc('agent_redeem_pairing', { p_code: 'AAAAA-BBBBB' });
    expect(again.data).toBeNull();
  });
  it('a teacher cannot add an agent through the API', async () => {
    const r = await teacherClient(url)
      .schema('core')
      .rpc('create_agent', { p_branch_id: branchId('B1'), p_name: 'Nope' });
    expect(r.error?.code).toBe('42501');
  });
});

describe('a running agent', () => {
  it('reports heartbeats, picks up a ping from the portal and replies in seconds', async () => {
    const p = await pairAgent(url, 'Ping test');
    startAgent(p);
    const o = await until(
      async () => {
        const { data } = await core().from('agent_overview').select('*').eq('id', p.agentId).single();
        return data?.online && data.version === '1.0.0-test' ? data : false;
      },
      10_000,
      'the agent to show as Online',
    );
    expect(o.capabilities).toEqual(['ping']);
    expect(o.free_disk_bytes).toBeGreaterThan(0);

    const t0 = Date.now();
    const sent = await core().rpc('send_agent_ping', { p_agent_id: p.agentId });
    expect(sent.error).toBeNull();
    const row = await status(sent.data, ['done']);
    const seconds = (Date.now() - t0) / 1000;
    console.log(`ping round trip (polling only, 1 s poll): ${seconds.toFixed(2)} s`);
    expect(seconds).toBeLessThan(5);
    expect(row.result).toMatchObject({ pong: true, agent_version: '1.0.0-test' });
    expect(row.attempts).toBe(1);
  });

  it('only runs jobs for its own branch', async () => {
    const b1 = await pairAgent(url, 'Branch one agent', 'B1');
    const b2 = await pairAgent(url, 'Branch two agent', 'B2');
    startAgent(b2);
    const j = enqueue(b1.branchId, 'ping');
    await wait(3500);
    expect(jobRow(j).status).toBe('queued');
    startAgent(b1);
    await status(j, ['done']);
    expect(jobRow(j).agent_id).toBe(b1.agentId);
  });

  it('three agents share 40 jobs and every job runs exactly once', async () => {
    const ps = await Promise.all(['Race 1', 'Race 2', 'Race 3'].map((n) => pairAgent(url, n)));
    const seen = new Map<string, number>();
    const perAgent = new Map<string, number>();
    const work = (id: string) => (r: HandlerRegistry) =>
      r.register('work', async (payload) => {
        const n = (payload as { n: number }).n;
        seen.set(String(n), (seen.get(String(n)) ?? 0) + 1);
        perAgent.set(id, (perAgent.get(id) ?? 0) + 1);
        await wait(5);
        return { n };
      });
    const ids = Array.from({ length: 40 }, (_, n) => enqueue(ps[0]!.branchId, 'work', JSON.stringify({ n })));
    ps.forEach((p) => startAgent(p, work(p.agentId)));
    await until(
      () => psql(`select count(*) from core.agent_jobs where type = 'work' and status = 'done'`) === '40',
      30_000,
      'all 40 jobs',
    );
    expect(seen.size).toBe(40);
    expect([...seen.values()].every((c) => c === 1)).toBe(true);
    expect(psql(`select count(*) from core.agent_jobs where type = 'work' and attempts <> 1`)).toBe('0');
    expect(ids).toHaveLength(40);
    console.log('jobs per agent:', [...perAgent.values()].join(', '));
  });

  it('survives the network dropping and picks the work up when it returns', async () => {
    const p = await pairAgent(url, 'Network test');
    let down = false;
    const flaky = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (down) throw new TypeError('fetch failed');
      return fetch(input, init);
    }) as typeof fetch;
    const agent = startAgent(p, undefined, { fetchFn: flaky });
    await until(() => agent.getState() === 'running', 10_000, 'connection');
    down = true;
    const j = enqueue(p.branchId, 'ping');
    await wait(3000);
    expect(jobRow(j).status).toBe('queued'); // nothing could be claimed while offline
    expect(agent.getState()).toBe('running'); // and the agent did not give up
    down = false;
    await status(j, ['done']);
  });

  it('asks for a new token when the database says the old one has expired', async () => {
    const p = await pairAgent(url, 'Token test');
    let signIns = 0;
    // The first token is already past PostgREST's 30-second clock allowance (so it answers "JWT expired") while the
    // agent believes it lasts an hour. The agent must sign in again by itself and carry on.
    startAgent(p, undefined, {
      tokenSecondsFor: (n) => (n === 1 ? -45 : 3600),
      claimedSeconds: 3600,
      onAuth: () => signIns++,
    });
    const j = enqueue(p.branchId, 'ping');
    await status(j, ['done']);
    expect(signIns).toBe(2);
  });
});

describe('failures, retries, time limits and cancel', () => {
  it('a failing job is retried later; a permanent failure is not', async () => {
    const p = await pairAgent(url, 'Retry test');
    startAgent(p, (r) => {
      r.register('flaky', async () => {
        throw new Error('printer is jammed');
      });
      r.register('broken', async () => {
        throw new PermanentError('the file is missing');
      });
    });
    const flaky = enqueue(p.branchId, 'flaky', '{}', 'null', 'null', '2');
    const broken = enqueue(p.branchId, 'broken');
    // wait for the FIRST failure to be recorded (a job is also "queued" before it was ever tried)
    const f = await until(
      () => {
        const r = jobRow(flaky);
        return r.attempts === 1 && r.status === 'queued' && r.error === 'printer is jammed' ? r : false;
      },
      15_000,
      'the first failure to be recorded',
    );
    expect(new Date(f.run_after).getTime()).toBeGreaterThan(Date.now() + 15_000); // waits about 30 s
    const b = await status(broken, ['failed']);
    expect(b.error).toBe('the file is missing');
    expect(b.attempts).toBe(1);
    // after the wait, the second (last) try fails for good
    psql(`update core.agent_jobs set run_after = now() where id = '${flaky}'`);
    const f2 = await status(flaky, ['failed']);
    expect(f2.attempts).toBe(2);
  });

  it('stops a job that runs too long', async () => {
    const p = await pairAgent(url, 'Timeout test');
    startAgent(
      p,
      (r) => r.register('hang', () => new Promise(() => undefined)),
      {},
      { runner: { cancelPollMs: 100, timeoutMarginMs: 4000 } },
    );
    const j = enqueue(p.branchId, 'hang', '{}', 'null', '5', '1');
    const row = await status(j, ['failed']);
    expect(row.error).toContain('longer than 5 seconds');
  });

  it('cancels a running job when the portal asks', async () => {
    const p = await pairAgent(url, 'Cancel test');
    let started = false;
    startAgent(p, (r) =>
      r.register(
        'long',
        (_p, ctx) =>
          new Promise((_res, rej) => {
            started = true;
            ctx.signal.addEventListener('abort', () => rej(new Error('stopped')));
          }),
      ),
    );
    const j = enqueue(p.branchId, 'long', '{}', 'null', '120');
    await until(() => started, 10_000, 'the job to start');
    const r = await core().rpc('cancel_agent_job', { p_job_id: j });
    expect(r.data).toBe('cancel_requested');
    const row = await status(j, ['cancelled']);
    expect(row.status).toBe('cancelled');
  });
});

describe('claiming is safe under a race', () => {
  it('twelve simultaneous claims from four agents take six jobs exactly once each', async () => {
    const ps = await Promise.all(['Claim 1', 'Claim 2', 'Claim 3', 'Claim 4'].map((n) => pairAgent(url, n)));
    const ids = Array.from({ length: 6 }, (_, n) =>
      enqueue(ps[0]!.branchId, 'racejob', JSON.stringify({ n })),
    );
    const clouds = ps.map((p) => cloudFor(url, p));
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => clouds[i % 4]!.claim(['racejob'])),
    );
    const got = results.filter(Boolean).map((j) => j!.id);
    expect(got).toHaveLength(6);
    expect(new Set(got).size).toBe(6);
    expect(new Set(got)).toEqual(new Set(ids));
    expect(
      psql(
        `select count(*) from core.agent_jobs where type = 'racejob' and attempts = 1 and status = 'claimed'`,
      ),
    ).toBe('6');
  });
});

describe('revoking', () => {
  it('a revoked agent stops at once, even though its token is still valid', async () => {
    const p = await pairAgent(url, 'Revoke test');
    const agent = startAgent(p);
    await until(() => agent.getState() === 'running', 10_000, 'connection');
    const ping = await core().rpc('send_agent_ping', { p_agent_id: p.agentId });
    await status(ping.data, ['done']);

    const revoked = await core().rpc('revoke_agent', { p_agent_id: p.agentId });
    expect(revoked.error).toBeNull();
    await until(() => agent.getState() === 'blocked', 10_000, 'the agent to notice');
    const j = enqueue(p.branchId, 'ping');
    await wait(3500);
    expect(jobRow(j).status).toBe('queued');
    const beat = psql(`select last_heartbeat_at from core.agent_status where agent_id = '${p.agentId}'`);
    await wait(2500);
    expect(psql(`select last_heartbeat_at from core.agent_status where agent_id = '${p.agentId}'`)).toBe(
      beat,
    );
    // direct calls with the still-valid token are refused by the database
    const direct = await cloudFor(url, p)
      .claim(['ping'])
      .then(
        () => 'allowed',
        (e: Error) => e.name,
      );
    expect(direct).toBe('AgentRejectedError');
  });
});
