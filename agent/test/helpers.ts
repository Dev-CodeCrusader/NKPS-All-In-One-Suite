import type { Cloud, Outcome, ReportExtra, RuntimeConfig } from '../src/cloud';
import type { HeartbeatStatus } from '../src/heartbeat';
import type { Job } from '../src/registry';

export const job = (over: Partial<Job> = {}): Job => ({
  id: crypto.randomUUID(),
  branch_id: 'branch-1',
  type: 'ping',
  payload: {},
  attempts: 1,
  max_attempts: 3,
  timeout_seconds: 30,
  ...over,
});

export type Report = { jobId: string; outcome: Outcome; extra: ReportExtra };

/** An in-memory stand-in for the portal. Failures can be switched on to test retries. */
export class FakeCloud implements Cloud {
  queue: Job[] = [];
  reports: Report[] = [];
  heartbeats: HeartbeatStatus[] = [];
  claimCalls = 0;
  configCalls = 0;
  cancelRequested = new Set<string>();
  /** Errors thrown by the next calls of each kind (consumed one at a time). */
  failures: Record<'heartbeat' | 'getConfig' | 'claim' | 'report' | 'subscribe', unknown[]> = {
    heartbeat: [],
    getConfig: [],
    claim: [],
    report: [],
    subscribe: [],
  };
  onChange: (() => void) | null = null;
  subscribed = 0;
  closed = false;
  config: RuntimeConfig = {
    agent_id: 'a1',
    branch_id: 'b1',
    name: 'Test',
    heartbeat_seconds: 1,
    poll_seconds: 1,
    update_check_hours: 24,
  };

  private maybeFail(kind: keyof FakeCloud['failures']) {
    const e = this.failures[kind].shift();
    if (e) throw e;
  }
  async heartbeat(s: HeartbeatStatus) {
    this.maybeFail('heartbeat');
    this.heartbeats.push(s);
  }
  async getConfig() {
    this.configCalls++;
    this.maybeFail('getConfig');
    return this.config;
  }
  async claim(types: string[]) {
    this.claimCalls++;
    this.maybeFail('claim');
    const i = this.queue.findIndex((j) => types.includes(j.type));
    return i >= 0 ? (this.queue.splice(i, 1)[0] as Job) : null;
  }
  async report(jobId: string, outcome: Outcome, extra: ReportExtra = {}) {
    this.maybeFail('report');
    this.reports.push({ jobId, outcome, extra });
    return { status: outcome };
  }
  async jobState(jobId: string) {
    return { status: 'running', cancel_requested: this.cancelRequested.has(jobId) };
  }
  async subscribe(onChange: () => void) {
    this.maybeFail('subscribe');
    this.onChange = onChange;
    this.subscribed++;
    return () => {
      this.onChange = null;
    };
  }
  async close() {
    this.closed = true;
  }
  final(jobId: string) {
    return this.reports.filter((r) => r.jobId === jobId && r.outcome !== 'running').at(-1);
  }
}

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(cond: () => boolean, ms = 3000, what = 'condition') {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await wait(10);
  }
}
