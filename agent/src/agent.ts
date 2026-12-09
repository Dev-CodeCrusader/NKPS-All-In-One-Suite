import { backoffDelay, sleep } from './backoff';
import type { Cloud, RuntimeConfig } from './cloud';
import { AgentRejectedError, messageOf } from './errors';
import { collectStatus } from './heartbeat';
import type { Logger } from './log';
import type { HandlerRegistry } from './registry';
import { JobRunner, type RunnerOptions } from './runner';

export type UpdateOutcome = {
  status: 'up-to-date' | 'staged' | 'skipped' | 'rejected';
  version?: string;
  reason?: string;
};

export type AgentOptions = {
  cloud: Cloud;
  registry: HandlerRegistry;
  log: Logger;
  version: string;
  /** Folder used to report free disk space. */
  dataDir: string;
  /** Looks for a signed update. Optional: without it the agent never updates itself. */
  checkForUpdate?: () => Promise<UpdateOutcome>;
  /** Called once, after the first successful report to the portal: this version is healthy. */
  onHealthy?: () => void;
  /** Multiplies the portal's "seconds" settings. 1000 in production; tests use a small number to run fast. */
  msPerSecond?: number;
  /** First update check this long after start, so a crash-looping new version never reaches it. */
  updateFirstDelayMs?: number;
  /** After the portal refuses the agent (revoked), look again this often. */
  blockedRetryMs?: number;
  runner?: Partial<RunnerOptions>;
};

export type StopReason = 'stopped' | 'update';
type State = 'starting' | 'running' | 'blocked' | 'stopped';

export class Agent {
  private state: State = 'starting';
  private cfg: RuntimeConfig | null = null;
  private readonly stopper = new AbortController();
  private readonly waker = { current: new AbortController() };
  private pendingWake = false;
  private stopReason: StopReason = 'stopped';
  private healthyReported = false;
  private readonly runner: JobRunner;
  private readonly ms: number;

  constructor(private readonly o: AgentOptions) {
    this.ms = o.msPerSecond ?? 1000;
    this.runner = new JobRunner({
      cloud: o.cloud,
      registry: o.registry,
      log: o.log,
      version: o.version,
      ...o.runner,
    });
  }

  getState(): State {
    return this.state;
  }

  /** Runs until stop() or until an update is staged. */
  async run(): Promise<StopReason> {
    const { log } = this.o;
    log.info('agent starting', { version: this.o.version, types: this.o.registry.types() });
    await Promise.all([this.heartbeatLoop(), this.jobLoop(), this.updateLoop()]);
    this.state = 'stopped';
    await this.o.cloud.close().catch(() => undefined);
    log.info('agent stopped', { reason: this.stopReason });
    return this.stopReason;
  }

  /** Graceful stop: no new jobs; a running job gets a few seconds to finish, then is asked to stop (and will be retried). */
  async stop(graceMs = 10_000): Promise<void> {
    if (this.stopper.signal.aborted) return;
    this.stopper.abort();
    this.waker.current.abort();
    if (this.runner.busy) {
      await sleep(graceMs, undefined).then(() => this.runner.abortCurrent('shutdown'));
    }
  }

  /** A job may have appeared: look now instead of waiting for the next poll. */
  wake(): void {
    this.pendingWake = true;
    this.waker.current.abort();
  }

  private get stopping() {
    return this.stopper.signal.aborted;
  }

  private async config(): Promise<RuntimeConfig> {
    if (!this.cfg) this.cfg = await this.o.cloud.getConfig();
    return this.cfg;
  }
  private seconds(name: 'heartbeat_seconds' | 'poll_seconds'): number {
    return (this.cfg?.[name] ?? (name === 'poll_seconds' ? 30 : 60)) * this.ms;
  }

  /** Common handling for a failed round trip. Returns how long to wait before the next try. */
  private onFailure(what: string, e: unknown, failures: number): number {
    if (e instanceof AgentRejectedError) {
      if (this.state !== 'blocked')
        this.o.log.error(`${e.message} The agent will not run jobs until it is paired again.`, {
          reason: e.reason,
        });
      this.state = 'blocked';
      this.cfg = null;
      return this.o.blockedRetryMs ?? 600_000;
    }
    const wait = backoffDelay(failures, { baseMs: Math.max(50, this.ms), maxMs: 300 * this.ms });
    this.o.log.warn(`${what} failed; trying again later`, { error: messageOf(e), failures, wait_ms: wait });
    return wait;
  }

  private async heartbeatLoop() {
    let failures = 0;
    while (!this.stopping) {
      let wait: number;
      try {
        await this.config();
        await this.o.cloud.heartbeat(
          await collectStatus(this.o.version, this.o.registry.types(), this.o.dataDir),
        );
        if (this.state !== 'running') {
          this.o.log.info('connected to the portal');
          this.state = 'running';
          this.wake(); // start looking for jobs now, not at the next poll
        }
        failures = 0;
        if (!this.healthyReported) {
          this.healthyReported = true;
          this.o.onHealthy?.();
        }
        wait = this.seconds('heartbeat_seconds');
      } catch (e) {
        wait = this.onFailure('heartbeat', e, ++failures);
      }
      await sleep(wait, this.stopper.signal);
    }
  }

  private async jobLoop() {
    let failures = 0;
    let unsubscribe: (() => void) | null = null;
    while (!this.stopping) {
      let wait: number;
      try {
        if (this.state === 'blocked' || !this.cfg) throw new Error('not connected yet');
        if (!unsubscribe) {
          unsubscribe = await this.o.cloud
            .subscribe(
              () => this.wake(),
              (s) => this.o.log.debug('live updates', { status: s }),
            )
            .catch((e) => {
              this.o.log.warn('live updates are not available; checking for jobs by polling', {
                error: messageOf(e),
              });
              return () => undefined;
            });
        }
        this.pendingWake = false;
        let job;
        const types = this.o.registry.types();
        while (!this.stopping && (job = await this.o.cloud.claim(types))) await this.runner.run(job);
        failures = 0;
        wait = this.seconds('poll_seconds');
      } catch (e) {
        if (e instanceof Error && e.message === 'not connected yet') {
          wait = this.ms; // about one second until the heartbeat loop has connected
        } else {
          wait = this.onFailure('checking for jobs', e, ++failures);
        }
      }
      if (this.pendingWake) continue; // something arrived while we were busy
      this.waker.current = new AbortController();
      const stopSignal = this.stopper.signal;
      await sleep(wait, AbortSignal.any([this.waker.current.signal, stopSignal]));
    }
    unsubscribe?.();
  }

  private async updateLoop() {
    if (!this.o.checkForUpdate) return;
    await sleep(this.o.updateFirstDelayMs ?? 300_000, this.stopper.signal);
    while (!this.stopping) {
      try {
        if (this.state === 'running') {
          const r = await this.o.checkForUpdate();
          if (r.status === 'staged') {
            this.o.log.info('update ready; restarting', { version: r.version });
            // Never cut a running job short for an update.
            while (this.runner.busy && !this.stopping)
              await sleep(Math.max(10, this.ms / 10), this.stopper.signal);
            this.stopReason = 'update';
            this.stopper.abort();
            this.waker.current.abort();
            return;
          }
          if (r.status === 'rejected') this.o.log.error('an update was refused', { reason: r.reason });
        }
      } catch (e) {
        this.o.log.warn('update check failed', { error: messageOf(e) });
      }
      const hours = this.cfg?.update_check_hours ?? 24;
      const base = hours * 3600_000 * (this.ms / 1000);
      await sleep(base * (0.9 + Math.random() * 0.2), this.stopper.signal);
    }
  }
}
