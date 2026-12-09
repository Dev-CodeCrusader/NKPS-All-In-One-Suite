import { hostname } from 'node:os';
import type { Cloud, Outcome } from './cloud';
import { AgentRejectedError, PermanentError, messageOf } from './errors';
import type { Logger } from './log';
import type { HandlerRegistry, Job } from './registry';
import { sleep } from './backoff';

type Why = 'timeout' | 'cancel' | 'shutdown';
export type RunResult = {
  jobId: string;
  outcome: 'done' | 'failed' | 'cancelled';
  retry: boolean;
  error?: string;
};

export type RunnerOptions = {
  cloud: Cloud;
  registry: HandlerRegistry;
  log: Logger;
  version: string;
  /** How often a running job is checked for a cancel request. */
  cancelPollMs?: number;
  /** Stop this long before the server's own time limit, so the agent can report first. */
  timeoutMarginMs?: number;
  /** Largest result the portal accepts is 64 KB; stay under it. */
  maxResultBytes?: number;
};

/** Runs one job at a time: reports progress, enforces the time limit, honours cancel and shutdown, reports the result. */
export class JobRunner {
  private current: { jobId: string; abort: (reason: string) => void } | null = null;
  constructor(private readonly o: RunnerOptions) {}

  get busy(): boolean {
    return this.current !== null;
  }

  /** Ask the running job (if any) to stop, for example because the agent is shutting down. */
  abortCurrent(reason: string): void {
    this.current?.abort(reason);
  }

  async run(job: Job): Promise<RunResult> {
    const { cloud, registry, log } = this.o;
    const jlog = (msg: string, extra: Record<string, unknown> = {}) =>
      log.info(msg, { job: job.id, type: job.type, attempt: job.attempts, ...extra });
    const handler = registry.get(job.type);
    if (!handler) {
      // Cannot happen when claiming by our own types, but never leave a job hanging.
      return this.finish(job, 'failed', { error: `This agent cannot run “${job.type}” jobs.`, retry: false });
    }

    const ac = new AbortController();
    let reason = null as Why | null;
    const abort = (r: string) => {
      if (!reason) {
        reason = r as Why;
        ac.abort(new Error(r));
      }
    };
    this.current = { jobId: job.id, abort };

    const margin = this.o.timeoutMarginMs ?? 2000;
    const timeoutMs = Math.max(1000, job.timeout_seconds * 1000 - margin);
    const timer = setTimeout(() => abort('timeout'), timeoutMs);

    // Cancel watcher: starts after a moment, so quick jobs never cost an extra request.
    const cancelEvery = this.o.cancelPollMs ?? 2000;
    const watcher = new AbortController();
    void (async () => {
      await sleep(Math.min(1000, cancelEvery), watcher.signal);
      while (!watcher.signal.aborted && !ac.signal.aborted) {
        try {
          const s = await cloud.jobState(job.id);
          if (s?.cancel_requested || (s && s.status !== 'claimed' && s.status !== 'running')) abort('cancel');
        } catch {
          /* a missed check is fine; the next one will do */
        }
        await sleep(cancelEvery, watcher.signal);
      }
    })();

    try {
      await this.safeReport(job, 'running');
      jlog('job started');
      const result = await Promise.race([
        handler(job.payload, {
          job,
          signal: ac.signal,
          log,
          agent: { version: this.o.version, hostname: hostname() },
        }),
        new Promise<never>((_, reject) =>
          ac.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
        ),
      ]);
      const size = Buffer.byteLength(JSON.stringify(result ?? null));
      if (size > (this.o.maxResultBytes ?? 60_000)) {
        return await this.finish(job, 'failed', {
          error: 'The job produced too large a result.',
          retry: false,
        });
      }
      jlog('job done');
      return await this.finish(job, 'done', { result: result ?? null });
    } catch (e) {
      if (reason === 'cancel') return await this.finish(job, 'cancelled', { error: 'Stopped on request.' });
      if (reason === 'timeout')
        return await this.finish(job, 'failed', {
          error: `Took longer than ${job.timeout_seconds} seconds.`,
          retry: true,
        });
      if (reason === 'shutdown')
        return await this.finish(job, 'failed', {
          error: 'The agent was stopped; the job will run again.',
          retry: true,
        });
      const permanent = e instanceof PermanentError;
      log.warn('job failed', { job: job.id, type: job.type, error: messageOf(e), permanent });
      return await this.finish(job, 'failed', { error: messageOf(e).slice(0, 500), retry: !permanent });
    } finally {
      clearTimeout(timer);
      watcher.abort();
      this.current = null;
    }
  }

  private async finish(
    job: Job,
    outcome: 'done' | 'failed' | 'cancelled',
    extra: { result?: unknown; error?: string; retry?: boolean },
  ): Promise<RunResult> {
    await this.safeReport(job, outcome, extra, 3);
    return { jobId: job.id, outcome, retry: extra.retry ?? false, error: extra.error };
  }

  /** Reports with a few quick retries. If it still fails, the server's own timeout puts the job back in the queue. */
  private async safeReport(
    job: Job,
    outcome: Outcome,
    extra: { result?: unknown; error?: string; retry?: boolean } = {},
    tries = 1,
  ) {
    for (let i = 1; i <= tries; i++) {
      try {
        const r = await this.o.cloud.report(job.id, outcome, extra);
        if (r.ignored)
          this.o.log.info('job was already closed by the portal', { job: job.id, status: r.status });
        return;
      } catch (e) {
        if (e instanceof AgentRejectedError) throw e;
        this.o.log.warn('could not report job', { job: job.id, outcome, try: i, error: messageOf(e) });
        if (i < tries) await sleep(500 * i);
      }
    }
  }
}
