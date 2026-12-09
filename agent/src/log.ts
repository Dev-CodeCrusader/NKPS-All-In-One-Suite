import { appendFileSync, mkdirSync, renameSync, rmSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { LogLevel } from './config';

export type Logger = {
  debug(msg: string, meta?: Record<string, unknown>): void;
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
  /** Anything registered here is replaced by [hidden] wherever it would be written. */
  addSecret(value: string): void;
};

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEY = /pass|secret|token|credential|authorization|apikey|api_key|cookie/i;

export type LoggerOptions = {
  dir?: string;
  level?: LogLevel;
  /** Rotate when the file would grow past this size. */
  maxBytes?: number;
  /** How many rotated files to keep (agent.log.1 ... agent.log.N). */
  keep?: number;
  stdout?: boolean;
  now?: () => Date;
};

/** JSON-lines log file with size-based rotation. Writes are synchronous: a crash never loses the last line. */
export function createLogger(o: LoggerOptions = {}): Logger {
  const {
    dir,
    level = 'info',
    maxBytes = 5 * 1024 * 1024,
    keep = 5,
    stdout = false,
    now = () => new Date(),
  } = o;
  const file = dir ? join(dir, 'agent.log') : null;
  if (dir) mkdirSync(dir, { recursive: true });
  const secrets = new Set<string>();

  const hide = (text: string) => {
    let out = text;
    for (const s of secrets) out = out.split(s).join('[hidden]');
    return out;
  };
  const clean = (v: unknown, depth = 0): unknown => {
    if (typeof v === 'string') return hide(v);
    if (v instanceof Error) return hide(v.message);
    if (v === null || typeof v !== 'object') return v;
    if (depth > 3) return '[…]';
    if (Array.isArray(v)) return v.slice(0, 20).map((x) => clean(x, depth + 1));
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).map(([k, x]) => [
        k,
        SECRET_KEY.test(k) ? '[hidden]' : clean(x, depth + 1),
      ]),
    );
  };

  function rotate(incoming: number) {
    if (!file || !existsSync(file)) return;
    if (statSync(file).size + incoming <= maxBytes) return;
    rmSync(`${file}.${keep}`, { force: true });
    for (let i = keep - 1; i >= 1; i--)
      if (existsSync(`${file}.${i}`)) renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    renameSync(file, `${file}.1`);
  }

  function write(lvl: LogLevel, msg: string, meta?: Record<string, unknown>) {
    if (ORDER[lvl] < ORDER[level]) return;
    const line =
      JSON.stringify({
        t: now().toISOString(),
        level: lvl,
        msg: hide(msg),
        ...(meta ? (clean(meta) as object) : {}),
      }) + '\n';
    if (file) {
      try {
        rotate(Buffer.byteLength(line));
        appendFileSync(file, line);
      } catch {
        /* a full disk must never stop the agent */
      }
    }
    if (stdout) (lvl === 'error' || lvl === 'warn' ? process.stderr : process.stdout).write(line);
  }

  return {
    debug: (m, x) => write('debug', m, x),
    info: (m, x) => write('info', m, x),
    warn: (m, x) => write('warn', m, x),
    error: (m, x) => write('error', m, x),
    addSecret: (v) => v && v.length >= 6 && secrets.add(v),
  };
}

export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {}, addSecret() {} };
