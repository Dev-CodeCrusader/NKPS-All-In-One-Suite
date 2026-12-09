import { afterEach, describe, expect, it } from 'vitest';
import { Agent, type AgentOptions } from '../src/agent';
import { AgentRejectedError, CloudUnavailableError } from '../src/errors';
import { silentLogger } from '../src/log';
import { HandlerRegistry } from '../src/registry';
import { FakeCloud, job, until, wait } from './helpers';

const running: Agent[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((a) => a.stop(50)));
});

function start(
  cloud: FakeCloud,
  register: (r: HandlerRegistry) => void = (r) => r.register('ping', async () => ({ pong: 1 })),
  extra: Partial<AgentOptions> = {},
) {
  const registry = new HandlerRegistry();
  register(registry);
  const agent = new Agent({
    cloud,
    registry,
    log: silentLogger,
    version: '1.0.0',
    dataDir: '/tmp',
    msPerSecond: 20,
    updateFirstDelayMs: 60_000,
    ...extra,
  });
  running.push(agent);
  const done = agent.run();
  return { agent, done };
}

describe('Agent', () => {
  it('connects, sends heartbeats on schedule and runs a queued job', async () => {
    const cloud = new FakeCloud();
    const j = job();
    cloud.queue.push(j);
    start(cloud);
    await until(() => cloud.final(j.id)?.outcome === 'done', 2000, 'the job to finish');
    await until(() => cloud.heartbeats.length >= 3, 2000, 'three heartbeats');
    expect(cloud.heartbeats[0]).toMatchObject({ version: '1.0.0', capabilities: ['ping'] });
    expect(cloud.heartbeats[0]?.hostname).toBeTruthy();
  });

  it('claims only the job types it has handlers for', async () => {
    const cloud = new FakeCloud();
    const other = job({ type: 'print.pdf' });
    cloud.queue.push(other);
    start(cloud);
    await wait(150);
    expect(cloud.queue).toContain(other);
  });

  it('a wake-up from live updates picks up a job before the next poll', async () => {
    const cloud = new FakeCloud();
    cloud.config = { ...cloud.config, poll_seconds: 600 }; // 12 s at test speed: only the wake-up can be this fast
    start(cloud);
    await until(() => cloud.subscribed === 1, 2000, 'live updates to start');
    await wait(80);
    const j = job();
    cloud.queue.push(j);
    cloud.onChange?.();
    await until(() => cloud.final(j.id)?.outcome === 'done', 1000, 'the job to run on the wake-up');
  });

  it('keeps polling when live updates cannot start', async () => {
    const cloud = new FakeCloud();
    cloud.failures.subscribe.push(new Error('websocket blocked by the firewall'));
    const j = job();
    start(cloud);
    await wait(100);
    cloud.queue.push(j);
    await until(() => cloud.final(j.id)?.outcome === 'done', 2000, 'the job to be found by polling');
  });

  it('drains a whole backlog one job at a time, in order', async () => {
    const cloud = new FakeCloud();
    const order: string[] = [];
    let concurrent = 0;
    let maxConcurrent = 0;
    const jobs = Array.from({ length: 6 }, (_, i) => job({ payload: { i } }));
    cloud.queue.push(...jobs);
    start(cloud, (r) =>
      r.register('ping', async (p) => {
        maxConcurrent = Math.max(maxConcurrent, ++concurrent);
        order.push(String((p as { i: number }).i));
        await wait(10);
        concurrent--;
      }),
    );
    await until(() => order.length === 6, 3000, 'all jobs');
    expect(order).toEqual(['0', '1', '2', '3', '4', '5']);
    expect(maxConcurrent).toBe(1);
  });

  it('survives the portal being unreachable and carries on afterwards', async () => {
    const cloud = new FakeCloud();
    const down = () => new CloudUnavailableError('offline');
    cloud.failures.getConfig.push(down(), down());
    cloud.failures.heartbeat.push(down());
    cloud.failures.claim.push(down(), down());
    const j = job();
    cloud.queue.push(j);
    const { agent } = start(cloud);
    await until(() => cloud.final(j.id)?.outcome === 'done', 5000, 'recovery');
    await until(() => agent.getState() === 'running', 5000, 'the connection to come back');
  });

  it('when the portal revokes the agent it stops taking jobs and stays alive', async () => {
    const cloud = new FakeCloud();
    const { agent } = start(cloud, undefined, { blockedRetryMs: 60_000 });
    await until(() => agent.getState() === 'running', 2000, 'connection');
    cloud.failures.heartbeat.push(new AgentRejectedError('revoked'));
    await until(() => agent.getState() === 'blocked', 2000, 'the blocked state');
    const j = job();
    cloud.queue.push(j);
    const before = cloud.claimCalls;
    await wait(200);
    expect(cloud.queue).toContain(j);
    expect(cloud.claimCalls).toBe(before);
  });

  it('stop() ends the loops, closes the connection and waits for no one', async () => {
    const cloud = new FakeCloud();
    const { agent, done } = start(cloud);
    await until(() => agent.getState() === 'running', 2000, 'connection');
    await agent.stop();
    expect(await done).toBe('stopped');
    expect(cloud.closed).toBe(true);
    expect(agent.getState()).toBe('stopped');
  });

  it('stop() asks a running job to stop after the grace period; the job is retried', async () => {
    const cloud = new FakeCloud();
    const j = job({ timeout_seconds: 60 });
    cloud.queue.push(j);
    const { agent, done } = start(cloud, (r) =>
      r.register(
        'ping',
        (_p, ctx) =>
          new Promise((_res, rej) => ctx.signal.addEventListener('abort', () => rej(new Error('x')))),
      ),
    );
    await until(
      () => cloud.reports.some((r) => r.jobId === j.id && r.outcome === 'running'),
      2000,
      'the job to start',
    );
    await agent.stop(50);
    await done;
    expect(cloud.final(j.id)?.extra).toMatchObject({ retry: true });
  });

  it('marks this version healthy once, after the first successful report', async () => {
    const cloud = new FakeCloud();
    let healthy = 0;
    start(cloud, undefined, { onHealthy: () => healthy++ });
    await until(() => cloud.heartbeats.length >= 3, 2000, 'heartbeats');
    expect(healthy).toBe(1);
  });

  it('an update that is staged ends the run with the “update” reason, after the current job', async () => {
    const cloud = new FakeCloud();
    let finished = false;
    const j = job();
    cloud.queue.push(j);
    const { done } = start(
      cloud,
      (r) =>
        r.register('ping', async () => {
          await wait(150);
          finished = true;
        }),
      {
        updateFirstDelayMs: 40,
        checkForUpdate: async () => ({ status: 'staged', version: '1.1.0' }),
      },
    );
    expect(await done).toBe('update');
    expect(finished).toBe(true);
    expect(cloud.final(j.id)?.outcome).toBe('done');
  });

  it('keeps running when an update is refused or the check fails', async () => {
    const cloud = new FakeCloud();
    let calls = 0;
    const { agent } = start(cloud, undefined, {
      updateFirstDelayMs: 20,
      checkForUpdate: async () => {
        calls++;
        if (calls === 1) return { status: 'rejected', reason: 'bad signature' };
        throw new Error('network');
      },
    });
    await until(() => calls >= 1, 2000, 'an update check');
    await wait(100);
    expect(agent.getState()).toBe('running');
  });
});
