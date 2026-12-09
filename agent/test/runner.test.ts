import { describe, expect, it } from 'vitest';
import { PermanentError } from '../src/errors';
import { silentLogger } from '../src/log';
import { HandlerRegistry } from '../src/registry';
import { JobRunner } from '../src/runner';
import { FakeCloud, job, wait } from './helpers';

function setup(
  register: (r: HandlerRegistry) => void,
  opts: Partial<ConstructorParameters<typeof JobRunner>[0]> = {},
) {
  const cloud = new FakeCloud();
  const registry = new HandlerRegistry();
  register(registry);
  const runner = new JobRunner({
    cloud,
    registry,
    log: silentLogger,
    version: '1.0.0',
    cancelPollMs: 20,
    timeoutMarginMs: 0,
    ...opts,
  });
  return { cloud, runner };
}

describe('JobRunner', () => {
  it('reports running, then done with the result', async () => {
    const { cloud, runner } = setup((r) => r.register('ping', async () => ({ pong: true })));
    const j = job();
    const res = await runner.run(j);
    expect(res.outcome).toBe('done');
    expect(cloud.reports.map((r) => r.outcome)).toEqual(['running', 'done']);
    expect(cloud.final(j.id)?.extra.result).toEqual({ pong: true });
    expect(runner.busy).toBe(false);
  });

  it('a handler that throws fails the job and asks for a retry', async () => {
    const { cloud, runner } = setup((r) =>
      r.register('ping', async () => {
        throw new Error('printer is busy');
      }),
    );
    const j = job();
    const res = await runner.run(j);
    expect(res).toMatchObject({ outcome: 'failed', retry: true, error: 'printer is busy' });
    expect(cloud.final(j.id)?.extra).toMatchObject({ error: 'printer is busy', retry: true });
  });

  it('a PermanentError fails at once without retry', async () => {
    const { cloud, runner } = setup((r) =>
      r.register('ping', async () => {
        throw new PermanentError('file is missing');
      }),
    );
    const j = job();
    expect((await runner.run(j)).retry).toBe(false);
    expect(cloud.final(j.id)?.extra.retry).toBe(false);
  });

  it('an unknown job type is failed, not left hanging', async () => {
    const { cloud, runner } = setup(() => undefined);
    const j = job({ type: 'mystery' });
    const res = await runner.run(j);
    expect(res).toMatchObject({ outcome: 'failed', retry: false });
    expect(cloud.final(j.id)?.extra.error).toContain('mystery');
  });

  it('stops a job at its time limit and asks for a retry', async () => {
    let sawAbort = false;
    const { cloud, runner } = setup(
      (r) =>
        r.register(
          'ping',
          (_p, ctx) =>
            new Promise((_res, rej) =>
              ctx.signal.addEventListener('abort', () => {
                sawAbort = true;
                rej(new Error('x'));
              }),
            ),
        ),
      { timeoutMarginMs: 0 },
    );
    const j = job({ timeout_seconds: 1 });
    const t = Date.now();
    const res = await runner.run(j);
    expect(Date.now() - t).toBeLessThan(2500);
    expect(sawAbort).toBe(true);
    expect(res).toMatchObject({ outcome: 'failed', retry: true });
    expect(cloud.final(j.id)?.extra.error).toContain('longer than 1 seconds');
  });

  it('stops a handler that ignores the abort signal, too', async () => {
    const { runner } = setup((r) => r.register('ping', () => new Promise(() => undefined)));
    const res = await runner.run(job({ timeout_seconds: 1 }));
    expect(res.outcome).toBe('failed');
  });

  it('honours a cancel request from the portal', async () => {
    const { cloud, runner } = setup((r) =>
      r.register(
        'ping',
        (_p, ctx) =>
          new Promise((_res, rej) => ctx.signal.addEventListener('abort', () => rej(new Error('x')))),
      ),
    );
    const j = job({ timeout_seconds: 60 });
    setTimeout(() => cloud.cancelRequested.add(j.id), 100);
    const res = await runner.run(j);
    expect(res.outcome).toBe('cancelled');
    expect(cloud.final(j.id)?.outcome).toBe('cancelled');
  });

  it('shutdown aborts the job and asks for a retry', async () => {
    const { runner } = setup((r) =>
      r.register(
        'ping',
        (_p, ctx) =>
          new Promise((_res, rej) => ctx.signal.addEventListener('abort', () => rej(new Error('x')))),
      ),
    );
    const j = job({ timeout_seconds: 60 });
    const p = runner.run(j);
    await wait(30);
    expect(runner.busy).toBe(true);
    runner.abortCurrent('shutdown');
    expect(await p).toMatchObject({ outcome: 'failed', retry: true });
  });

  it('refuses a result that is too large', async () => {
    const { runner } = setup((r) => r.register('ping', async () => 'x'.repeat(5000)), {
      maxResultBytes: 1000,
    });
    expect(await runner.run(job())).toMatchObject({ outcome: 'failed', retry: false });
  });

  it('retries reporting a few times when the network blips', async () => {
    const { cloud, runner } = setup((r) => r.register('ping', async () => 'ok'));
    cloud.failures.report.push(undefined, new Error('offline'), new Error('offline')); // running ok; done fails twice
    const j = job();
    await runner.run(j);
    expect(cloud.final(j.id)?.outcome).toBe('done');
  });

  it('a quick job never asks the portal about cancellation', async () => {
    let asked = 0;
    const { cloud, runner } = setup((r) => r.register('ping', async () => 'ok'), { cancelPollMs: 500 });
    cloud.jobState = async () => {
      asked++;
      return { status: 'running', cancel_requested: false };
    };
    await runner.run(job());
    expect(asked).toBe(0);
  });
});
