import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigError } from './errors';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** config.json: the only settings kept on the computer. Everything else (timings, limits) comes from the portal's settings. */
export type AgentConfig = {
  supabaseUrl: string;
  supabaseAnonKey: string;
  /** Where latest.json and the signed update packages are published. Empty: updates are off. */
  releaseBaseUrl: string | null;
  logLevel: LogLevel;
};

export function resolveHome(
  env: NodeJS.ProcessEnv = process.env,
  platform: string = process.platform,
): string {
  if (env.NKPS_AGENT_HOME) return env.NKPS_AGENT_HOME;
  if (platform === 'win32') return join(env.ProgramData ?? 'C:\\ProgramData', 'NKPS-Agent');
  return join(env.HOME ?? '/tmp', '.nkps-agent'); // development only; the agent is a Windows service
}

export const agentPaths = (home: string) => ({
  home,
  config: join(home, 'config.json'),
  credential: join(home, 'credential.json'),
  logs: join(home, 'logs'),
  releases: join(home, 'releases'),
  state: join(home, 'release-state.json'),
  tmp: join(home, 'tmp'),
});
export type AgentPaths = ReturnType<typeof agentPaths>;

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

function httpsUrl(value: unknown, field: string, { allowEmpty = false } = {}): string | null {
  if (value === undefined || value === null || value === '') {
    if (allowEmpty) return null;
    throw new ConfigError(`config.json: “${field}” is missing.`);
  }
  if (typeof value !== 'string') throw new ConfigError(`config.json: “${field}” must be a web address.`);
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new ConfigError(`config.json: “${field}” is not a valid web address.`);
  }
  // Plain http is accepted for this computer only (development and tests). Everything else must be https.
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOCAL.test(u.host))) {
    throw new ConfigError(`config.json: “${field}” must start with https://.`);
  }
  return value.replace(/\/+$/, '');
}

export function parseConfig(raw: unknown): AgentConfig {
  if (typeof raw !== 'object' || raw === null) throw new ConfigError('config.json is not valid.');
  const r = raw as Record<string, unknown>;
  const key = r.supabaseAnonKey;
  if (typeof key !== 'string' || key.trim().length < 8)
    throw new ConfigError('config.json: “supabaseAnonKey” is missing.');
  const level = r.logLevel ?? 'info';
  if (level !== 'debug' && level !== 'info' && level !== 'warn' && level !== 'error') {
    throw new ConfigError('config.json: “logLevel” must be debug, info, warn or error.');
  }
  return {
    supabaseUrl: httpsUrl(r.supabaseUrl, 'supabaseUrl') as string,
    supabaseAnonKey: key.trim(),
    releaseBaseUrl: httpsUrl(r.releaseBaseUrl, 'releaseBaseUrl', { allowEmpty: true }),
    logLevel: level,
  };
}

export function loadConfig(home: string): AgentConfig {
  let text: string;
  try {
    text = readFileSync(agentPaths(home).config, 'utf8');
  } catch {
    throw new ConfigError(`No config.json in ${home}. Run the installer again.`);
  }
  try {
    return parseConfig(JSON.parse(text.replace(/^\uFEFF/, ''))); // PowerShell may write a byte-order mark
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    throw new ConfigError('config.json is not valid JSON.');
  }
}
