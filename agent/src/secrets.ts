import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { ConfigError } from './errors';

/** What the computer remembers after pairing. The credential is the agent's long-lived password. */
export type StoredCredential = {
  agentId: string;
  branchId: string;
  name: string;
  credential: string;
  registeredAt: string;
};

export interface SecretStore {
  save(c: StoredCredential): Promise<void>;
  load(): Promise<StoredCredential | null>;
}

type FileEnvelope = { v: 1; scheme: 'dpapi-machine' | 'plain-dev'; data: string };

/** Runs a PowerShell script with the given text on stdin and returns what it prints. Replaceable in tests. */
export type PowerShellRunner = (script: string, stdin: string) => Promise<string>;

export const defaultPowerShell: PowerShellRunner = (script, stdin) =>
  new Promise((resolve, reject) => {
    const ps = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      {
        windowsHide: true,
      },
    );
    let out = '';
    let err = '';
    ps.stdout.on('data', (d) => (out += d));
    ps.stderr.on('data', (d) => (err += d));
    ps.on('error', reject);
    ps.on('close', (code) =>
      code === 0
        ? resolve(out.trim())
        : reject(new Error(`PowerShell failed (${code}): ${err.trim().slice(0, 200)}`)),
    );
    ps.stdin.end(stdin);
  });

// The secret travels on stdin, never on the command line (command lines are visible to other programs).
// LocalMachine scope: the installer (an administrator) and the service account can both read it, other computers cannot.
const ENTROPY = 'NKPS-Agent-credential-v1';
const PROTECT =
  `Add-Type -AssemblyName System.Security; $in = [Console]::In.ReadToEnd().Trim(); ` +
  `$b = [Convert]::FromBase64String($in); $e = [Text.Encoding]::UTF8.GetBytes('${ENTROPY}'); ` +
  `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b, $e, 'LocalMachine'))`;
const UNPROTECT =
  `Add-Type -AssemblyName System.Security; $in = [Console]::In.ReadToEnd().Trim(); ` +
  `$b = [Convert]::FromBase64String($in); $e = [Text.Encoding]::UTF8.GetBytes('${ENTROPY}'); ` +
  `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b, $e, 'LocalMachine'))`;
export const DPAPI_SCRIPTS = { PROTECT, UNPROTECT };

function writeAtomic(file: string, text: string, mode: number) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode });
  renameSync(tmp, file);
}
function readEnvelope(file: string): FileEnvelope | null {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const env = JSON.parse(text.replace(/^\uFEFF/, '')) as FileEnvelope;
  if (env.v !== 1 || typeof env.data !== 'string')
    throw new ConfigError('The saved credential is not readable. Pair the agent again.');
  return env;
}

/** Windows: the credential is encrypted with DPAPI before it touches the disk. */
export class DpapiSecretStore implements SecretStore {
  constructor(
    private readonly file: string,
    private readonly run: PowerShellRunner = defaultPowerShell,
  ) {}
  async save(c: StoredCredential): Promise<void> {
    const plain = Buffer.from(JSON.stringify(c), 'utf8').toString('base64');
    const data = await this.run(PROTECT, plain);
    if (!data) throw new Error('Encrypting the credential failed.');
    writeAtomic(
      this.file,
      JSON.stringify({ v: 1, scheme: 'dpapi-machine', data } satisfies FileEnvelope),
      0o600,
    );
  }
  async load(): Promise<StoredCredential | null> {
    const env = readEnvelope(this.file);
    if (!env) return null;
    if (env.scheme !== 'dpapi-machine')
      throw new ConfigError('The saved credential was not made on Windows. Pair the agent again.');
    const plain = await this.run(UNPROTECT, env.data);
    return JSON.parse(Buffer.from(plain, 'base64').toString('utf8')) as StoredCredential;
  }
}

/** Development and tests only: plain text, file mode 0600. Refused unless explicitly allowed. */
export class PlainDevSecretStore implements SecretStore {
  constructor(private readonly file: string) {}
  async save(c: StoredCredential): Promise<void> {
    writeAtomic(
      this.file,
      JSON.stringify({ v: 1, scheme: 'plain-dev', data: JSON.stringify(c) } satisfies FileEnvelope),
      0o600,
    );
    try {
      chmodSync(this.file, 0o600);
    } catch {
      /* not supported on this file system */
    }
  }
  async load(): Promise<StoredCredential | null> {
    const env = readEnvelope(this.file);
    if (!env) return null;
    if (env.scheme !== 'plain-dev')
      throw new ConfigError('The saved credential is encrypted for Windows and cannot be read here.');
    return JSON.parse(env.data) as StoredCredential;
  }
}

export function createSecretStore(
  file: string,
  opts: { platform?: string; env?: NodeJS.ProcessEnv; run?: PowerShellRunner } = {},
): SecretStore {
  const { platform = process.platform, env = process.env, run } = opts;
  if (platform === 'win32') return new DpapiSecretStore(file, run);
  if (env.NKPS_AGENT_ALLOW_PLAIN_SECRETS === '1') return new PlainDevSecretStore(file);
  throw new ConfigError('The agent keeps its credential encrypted with Windows. Run it on Windows.');
}
