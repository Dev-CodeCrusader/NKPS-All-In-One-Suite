import { createClient } from '@supabase/supabase-js';
import type { AgentConfig } from './config';
import { AgentRejectedError, CloudError, CloudUnavailableError, messageOf } from './errors';
import type { HeartbeatStatus } from './heartbeat';
import type { Logger } from './log';
import type { Job } from './registry';
import type { StoredCredential } from './secrets';

export type Session = {
  accessToken: string;
  /** epoch seconds */ expiresAt: number;
  agentId: string;
  branchId: string;
};
export type Authenticator = () => Promise<Session>;

/** Values the portal's settings give the agent (core.agent_config). */
export type RuntimeConfig = {
  agent_id: string;
  branch_id: string;
  name: string;
  heartbeat_seconds: number;
  poll_seconds: number;
  update_check_hours: number;
};

export type Outcome = 'running' | 'done' | 'failed' | 'cancelled';
export type ReportExtra = { result?: unknown; error?: string; retry?: boolean };

/** Everything the agent needs from the cloud. The real one is SupabaseCloud; tests use fakes. */
export interface Cloud {
  heartbeat(status: HeartbeatStatus): Promise<void>;
  getConfig(): Promise<RuntimeConfig>;
  claim(types: string[]): Promise<Job | null>;
  report(
    jobId: string,
    outcome: Outcome,
    extra?: ReportExtra,
  ): Promise<{ status: string; ignored?: boolean }>;
  jobState(jobId: string): Promise<{ status: string; cancel_requested: boolean } | null>;
  /** Tells the agent when a job may have appeared. Polling still runs, so a missed event only costs seconds. */
  subscribe(onChange: () => void, onStatus?: (status: string) => void): Promise<() => void>;
  close(): Promise<void>;
}

/** Asks the agent-auth Edge Function for a short-lived access token. */
export function httpAuthenticator(
  cfg: AgentConfig,
  creds: Pick<StoredCredential, 'agentId' | 'credential'>,
  fetchFn: typeof fetch = fetch,
): Authenticator {
  return async () => {
    let res: Response;
    try {
      res = await fetchFn(`${cfg.supabaseUrl}/functions/v1/agent-auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: cfg.supabaseAnonKey },
        body: JSON.stringify({ agent_id: creds.agentId, credential: creds.credential }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new CloudUnavailableError(`Cannot reach the portal: ${messageOf(e)}`);
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 403 && body.code === 'revoked') throw new AgentRejectedError('revoked');
    if (res.status === 401) throw new AgentRejectedError('unauthorized');
    if (!res.ok || typeof body.access_token !== 'string')
      throw new CloudUnavailableError(`Sign-in failed (${res.status}).`);
    return {
      accessToken: body.access_token,
      expiresAt: Number(body.expires_at) || Math.floor(Date.now() / 1000) + Number(body.expires_in || 3600),
      agentId: String(body.agent_id),
      branchId: String(body.branch_id),
    };
  };
}

type DbError = { code?: string; message?: string };

function makeClient(cfg: AgentConfig, token: () => string, fetchFn?: typeof fetch) {
  return createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    db: { schema: 'core' },
    auth: { persistSession: false, autoRefreshToken: false },
    accessToken: async () => token(),
    realtime: { params: { eventsPerSecond: 5 } },
    ...(fetchFn ? { global: { fetch: fetchFn } } : {}),
  });
}
const RENEW_BEFORE_SECONDS = 300;

export class SupabaseCloud implements Cloud {
  private session: Session | null = null;
  private authInFlight: Promise<Session> | null = null;
  private readonly sb: ReturnType<typeof makeClient>;

  constructor(
    cfg: AgentConfig,
    private readonly authenticate: Authenticator,
    private readonly log: Logger,
    private readonly now: () => number = () => Date.now(),
    fetchFn?: typeof fetch,
  ) {
    this.sb = makeClient(cfg, () => this.session?.accessToken ?? cfg.supabaseAnonKey, fetchFn);
  }

  /** One sign-in at a time; renewed five minutes before it runs out. */
  private async token(force = false): Promise<void> {
    const fresh = this.session && this.session.expiresAt - this.now() / 1000 > RENEW_BEFORE_SECONDS;
    if (fresh && !force) return;
    this.authInFlight ??= this.authenticate().finally(() => (this.authInFlight = null));
    this.session = await this.authInFlight;
    this.log.debug('signed in', { expires_at: this.session.expiresAt });
    await this.sb.realtime.setAuth(this.session.accessToken).catch(() => undefined);
  }

  private fail(e: DbError): never {
    if (e.code === '42501') throw new AgentRejectedError('revoked');
    if (!e.code) throw new CloudUnavailableError(e.message || 'No answer from the portal.'); // network errors carry no SQL code
    throw new CloudError(e.message || 'The portal refused the request.', e.code);
  }
  private expired(e: DbError) {
    return e.code === 'PGRST301' || e.code === 'PGRST303' || /jwt expired/i.test(e.message ?? '');
  }

  private async rpc<T>(name: string, args?: Record<string, unknown>): Promise<T | null> {
    await this.token();
    let res = await this.sb.rpc(name, args);
    if (res.error && this.expired(res.error)) {
      await this.token(true);
      res = await this.sb.rpc(name, args);
    }
    if (res.error) this.fail(res.error);
    return (res.data ?? null) as T | null;
  }

  async heartbeat(s: HeartbeatStatus): Promise<void> {
    await this.rpc('agent_heartbeat', {
      p_hostname: s.hostname,
      p_version: s.version,
      p_capabilities: s.capabilities,
      p_free_disk_bytes: s.free_disk_bytes,
    });
  }

  async getConfig(): Promise<RuntimeConfig> {
    const c = await this.rpc<RuntimeConfig>('agent_config');
    if (!c) throw new CloudError('The portal sent no settings.');
    return c;
  }

  claim(types: string[]): Promise<Job | null> {
    return this.rpc<Job>('claim_agent_job', { p_types: types });
  }

  async report(jobId: string, outcome: Outcome, extra: ReportExtra = {}) {
    const r = await this.rpc<{ status: string; ignored?: boolean }>('report_agent_job', {
      p_job_id: jobId,
      p_outcome: outcome,
      p_result: extra.result ?? null,
      p_error: extra.error ?? null,
      p_retry: extra.retry ?? false,
    });
    return r ?? { status: 'unknown' };
  }

  async jobState(jobId: string) {
    await this.token();
    const { data, error } = await this.sb
      .from('agent_jobs')
      .select('status, cancel_requested')
      .eq('id', jobId)
      .maybeSingle();
    if (error) this.fail(error);
    return (data as { status: string; cancel_requested: boolean } | null) ?? null;
  }

  async subscribe(onChange: () => void, onStatus?: (s: string) => void): Promise<() => void> {
    await this.token();
    const s = this.session as Session;
    const channel = this.sb
      .channel(`agent-jobs-${s.agentId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'core', table: 'agent_jobs', filter: `branch_id=eq.${s.branchId}` },
        () => onChange(),
      )
      .subscribe((status) => onStatus?.(status));
    return () => void this.sb.removeChannel(channel);
  }

  async close(): Promise<void> {
    await this.sb.removeAllChannels();
  }
}
