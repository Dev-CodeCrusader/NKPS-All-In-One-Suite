import { hostname } from 'node:os';
import { Agent } from './agent';
import { httpAuthenticator, SupabaseCloud, type Cloud } from './cloud';
import { agentPaths, loadConfig, type AgentConfig } from './config';
import { ConfigError, messageOf } from './errors';
import { registerBuiltInHandlers } from './handlers';
import { createLogger, type Logger } from './log';
import { HandlerRegistry } from './registry';
import { createSecretStore, type SecretStore } from './secrets';
import { checkForUpdate } from './update/updater';
import { UPDATE_PUBLIC_KEY } from './update/key';
import { publicKeyFromBase64 } from './update/manifest';
import { markHealthy, readState, writeState } from './update/state';
import { UPDATE_EXIT_CODE } from './version';

export type CliContext = {
  home: string;
  version: string;
  out?: (line: string) => void;
  fetchFn?: typeof fetch;
  store?: SecretStore;
  makeCloud?: (cfg: AgentConfig, log: Logger, creds: { agentId: string; credential: string }) => Cloud;
  /** Overrides, for tests. */
  updateKey?: string | null;
  /** Install handlers for stop signals. Off in tests. */
  handleSignals?: boolean;
  console?: boolean;
  /** Test speed-ups. */
  updateFirstDelayMs?: number;
  msPerSecond?: number;
};

const flag = (args: string[], name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const HELP = `NKPS Local Agent

  run                     Run the agent (this is what the Windows service does)
  register --code CODE    Pair this computer using the code shown in the portal
  status                  Show whether this computer is paired and which version is installed
  check-update            Look for a new signed release now
  version                 Print the version
`;

export async function cli(argv: string[], ctx: CliContext): Promise<number> {
  const out = ctx.out ?? ((l: string) => console.log(l));
  const [command = 'run', ...rest] = argv;
  try {
    switch (command) {
      case 'version':
        out(ctx.version);
        return 0;
      case 'register':
        return await register(rest, ctx, out);
      case 'status':
        return await status(ctx, out);
      case 'check-update':
        return await updateNow(ctx, out);
      case 'run':
        return await runAgent(ctx);
      case 'help':
      case '--help':
        out(HELP);
        return 0;
      default:
        out(`Unknown command “${command}”.\n\n${HELP}`);
        return 2;
    }
  } catch (e) {
    out(e instanceof ConfigError ? e.message : `Something went wrong: ${messageOf(e)}`);
    return 1;
  }
}

function secretStore(ctx: CliContext) {
  return ctx.store ?? createSecretStore(agentPaths(ctx.home).credential);
}

async function register(args: string[], ctx: CliContext, out: (l: string) => void): Promise<number> {
  const code = flag(args, '--code');
  if (!code) {
    out('Add the pairing code from the portal: register --code ABCDE-FGH23');
    return 2;
  }
  const cfg = loadConfig(ctx.home);
  const store = secretStore(ctx);
  const fetchFn = ctx.fetchFn ?? fetch;
  const res = await fetchFn(`${cfg.supabaseUrl}/functions/v1/agent-register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: cfg.supabaseAnonKey },
    body: JSON.stringify({
      pairing_code: code,
      hostname: hostname(),
      version: ctx.version,
      capabilities: registerBuiltInHandlers(new HandlerRegistry()).types(),
    }),
    signal: AbortSignal.timeout(30_000),
  }).catch((e) => {
    throw new ConfigError(`Cannot reach the portal: ${messageOf(e)}`);
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status !== 201 || typeof body.credential !== 'string') {
    out(typeof body.error === 'string' ? body.error : `Pairing failed (${res.status}).`);
    return 1;
  }
  await store.save({
    agentId: String(body.agent_id),
    branchId: String(body.branch_id),
    name: String(body.name),
    credential: body.credential,
    registeredAt: new Date().toISOString(),
  });
  out(
    `Paired as “${String(body.name)}”. The agent will show as Online in the portal within a minute or two once the service is running.`,
  );
  return 0;
}

async function status(ctx: CliContext, out: (l: string) => void): Promise<number> {
  const paths = agentPaths(ctx.home);
  const creds = await secretStore(ctx)
    .load()
    .catch(() => null);
  const state = readState(paths.state);
  out(`Version:  ${ctx.version}`);
  out(`Paired:   ${creds ? `yes, as “${creds.name}”` : 'no'}`);
  if (state)
    out(
      `Release:  ${state.current}${state.state === 'trial' ? ' (new, not yet confirmed)' : ''}${state.previous ? `, previous ${state.previous}` : ''}`,
    );
  return creds ? 0 : 1;
}

function updater(ctx: CliContext, cfg: AgentConfig, log: Logger) {
  const keyText = ctx.updateKey === undefined ? UPDATE_PUBLIC_KEY : ctx.updateKey;
  if (!cfg.releaseBaseUrl || !keyText) return undefined;
  const publicKey = publicKeyFromBase64(keyText);
  return () =>
    checkForUpdate({
      baseUrl: cfg.releaseBaseUrl as string,
      publicKey,
      currentVersion: ctx.version,
      paths: agentPaths(ctx.home),
      log,
      fetchFn: ctx.fetchFn,
    });
}

async function updateNow(ctx: CliContext, out: (l: string) => void): Promise<number> {
  const cfg = loadConfig(ctx.home);
  const check = updater(ctx, cfg, createLogger({ dir: agentPaths(ctx.home).logs }));
  if (!check) {
    out('Updates are switched off on this computer (no release address or no signing key).');
    return 1;
  }
  const r = await check();
  out(
    r.status === 'staged'
      ? `Version ${r.version} is ready. Restart the service to use it.`
      : `${r.status}${r.reason ? `: ${r.reason}` : ''}`,
  );
  return r.status === 'rejected' ? 1 : 0;
}

async function runAgent(ctx: CliContext): Promise<number> {
  const paths = agentPaths(ctx.home);
  const cfg = loadConfig(ctx.home);
  const log = createLogger({ dir: paths.logs, level: cfg.logLevel, stdout: ctx.console ?? false });
  const creds = await secretStore(ctx).load();
  if (!creds) {
    log.error('This computer is not paired. Run: register --code <code from the portal>');
    return 2;
  }
  log.addSecret(creds.credential);

  const registry = registerBuiltInHandlers(new HandlerRegistry());
  const cloud = ctx.makeCloud
    ? ctx.makeCloud(cfg, log, creds)
    : new SupabaseCloud(cfg, httpAuthenticator(cfg, creds, ctx.fetchFn), log);
  const agent = new Agent({
    cloud,
    registry,
    log,
    version: ctx.version,
    dataDir: paths.home,
    checkForUpdate: updater(ctx, cfg, log),
    updateFirstDelayMs: ctx.updateFirstDelayMs,
    msPerSecond: ctx.msPerSecond,
    onHealthy: () => {
      const s = readState(paths.state);
      if (s) writeState(paths.state, markHealthy(s));
    },
  });

  if (ctx.handleSignals !== false) {
    const stop = (sig: string) => {
      log.info('stop requested', { signal: sig });
      void agent.stop();
    };
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const) process.on(sig, () => stop(sig));
  }
  process.on('unhandledRejection', (e) => log.error('unexpected error', { error: messageOf(e) }));

  const reason = await agent.run();
  return reason === 'update' ? UPDATE_EXIT_CODE : 0;
}
