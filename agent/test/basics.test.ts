import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { backoffDelay, sleep } from '../src/backoff';
import { parseConfig, resolveHome } from '../src/config';
import { ConfigError } from '../src/errors';
import { createLogger } from '../src/log';
import { HandlerRegistry } from '../src/registry';
import {
  createSecretStore,
  DPAPI_SCRIPTS,
  DpapiSecretStore,
  PlainDevSecretStore,
  type StoredCredential,
} from '../src/secrets';

const tmp = () => mkdtempSync(join(tmpdir(), 'nkps-agent-'));

describe('backoff', () => {
  it('doubles from 1 second and stops at 5 minutes', () => {
    const none = { jitter: 0 };
    expect([1, 2, 3, 4, 5].map((n) => backoffDelay(n, none))).toEqual([1000, 2000, 4000, 8000, 16000]);
    expect(backoffDelay(30, none)).toBe(300_000);
    expect(backoffDelay(500, none)).toBe(300_000);
  });
  it('spreads retries by up to 20 percent and never exceeds the cap', () => {
    expect(backoffDelay(3, { random: () => 0 })).toBe(3200);
    expect(backoffDelay(3, { random: () => 1 })).toBe(4800);
    expect(backoffDelay(30, { random: () => 1 })).toBe(300_000);
  });
  it('a sleep ends early when told to', async () => {
    const ac = new AbortController();
    const t = Date.now();
    setTimeout(() => ac.abort(), 20);
    await sleep(5000, ac.signal);
    expect(Date.now() - t).toBeLessThan(500);
    await sleep(5000, ac.signal); // already aborted: returns at once
  });
});

describe('config', () => {
  const ok = {
    supabaseUrl: 'https://abc.supabase.co/',
    supabaseAnonKey: 'anon-key-123',
    releaseBaseUrl: 'https://rel.example.com/agent/',
  };
  it('accepts a good config and tidies addresses', () => {
    expect(parseConfig(ok)).toEqual({
      supabaseUrl: 'https://abc.supabase.co',
      supabaseAnonKey: 'anon-key-123',
      releaseBaseUrl: 'https://rel.example.com/agent',
      logLevel: 'info',
    });
    expect(parseConfig({ ...ok, releaseBaseUrl: '' }).releaseBaseUrl).toBeNull();
  });
  it('allows plain http only for this computer', () => {
    expect(parseConfig({ ...ok, supabaseUrl: 'http://127.0.0.1:3000' }).supabaseUrl).toBe(
      'http://127.0.0.1:3000',
    );
    expect(() => parseConfig({ ...ok, supabaseUrl: 'http://abc.supabase.co' })).toThrow(/https/);
    expect(() => parseConfig({ ...ok, releaseBaseUrl: 'http://evil.example.com' })).toThrow(/https/);
  });
  it.each([
    ['not an object', 'x'],
    ['no url', { ...ok, supabaseUrl: undefined }],
    ['bad url', { ...ok, supabaseUrl: 'nope' }],
    ['no key', { ...ok, supabaseAnonKey: '' }],
    ['bad level', { ...ok, logLevel: 'loud' }],
  ])('rejects %s in plain words', (_n, raw) => {
    expect(() => parseConfig(raw)).toThrow(ConfigError);
  });
  it('finds its folder', () => {
    expect(resolveHome({ NKPS_AGENT_HOME: '/x' }, 'win32')).toBe('/x');
    expect(resolveHome({ ProgramData: 'D:\\PD' }, 'win32')).toContain('NKPS-Agent');
  });
});

describe('log', () => {
  it('writes JSON lines, hides secrets, and respects the level', () => {
    const dir = tmp();
    const log = createLogger({ dir, level: 'info' });
    log.addSecret('s3cr3t-credential-value');
    log.debug('too quiet');
    log.info('hello s3cr3t-credential-value', {
      credential: 'abc',
      nested: { token: 'zzz', note: 'has s3cr3t-credential-value inside' },
      ok: 1,
    });
    const text = readFileSync(join(dir, 'agent.log'), 'utf8');
    expect(text).not.toContain('s3cr3t-credential-value');
    expect(text).not.toContain('zzz');
    expect(text).not.toContain('too quiet');
    const line = JSON.parse(text.trim());
    expect(line).toMatchObject({ level: 'info', ok: 1, credential: '[hidden]' });
  });
  it('rotates by size and keeps a fixed number of old files', () => {
    const dir = tmp();
    const log = createLogger({ dir, maxBytes: 600, keep: 3 });
    for (let i = 0; i < 80; i++) log.info(`line number ${i} ${'x'.repeat(40)}`);
    const files = readdirSync(dir).sort();
    expect(files).toEqual(['agent.log', 'agent.log.1', 'agent.log.2', 'agent.log.3']);
    for (const f of files) expect(statSync(join(dir, f)).size).toBeLessThanOrEqual(700);
    expect(readFileSync(join(dir, 'agent.log'), 'utf8')).toContain('line number 79');
  });
  it('never throws when the folder disappears', () => {
    const dir = tmp();
    const log = createLogger({ dir });
    writeFileSync(join(dir, 'agent.log'), '');
    expect(() => log.error('still fine')).not.toThrow();
  });
});

describe('secret store', () => {
  const cred: StoredCredential = {
    agentId: 'a',
    branchId: 'b',
    name: 'Front office',
    credential: 'PLAIN-SECRET-VALUE-0123456789',
    registeredAt: 'now',
  };

  it('DPAPI: the secret goes in on stdin, never in the script, and is not written in clear', async () => {
    const calls: { script: string; stdin: string }[] = [];
    // A pretend DPAPI: "encrypts" by reversing the base64 text.
    const fake = async (script: string, stdin: string) => {
      calls.push({ script, stdin });
      return script === DPAPI_SCRIPTS.PROTECT
        ? [...stdin.trim()].reverse().join('')
        : [...stdin.trim()].reverse().join('');
    };
    const file = join(tmp(), 'credential.json');
    const store = new DpapiSecretStore(file, fake);
    await store.save(cred);
    const onDisk = readFileSync(file, 'utf8');
    expect(onDisk).not.toContain('PLAIN-SECRET-VALUE');
    expect(onDisk).not.toContain(Buffer.from(cred.credential).toString('base64'));
    expect(JSON.parse(onDisk)).toMatchObject({ v: 1, scheme: 'dpapi-machine' });
    expect(calls[0]?.script).not.toContain('PLAIN-SECRET');
    expect(calls[0]?.script).toContain('LocalMachine');
    expect(Buffer.from(calls[0]?.stdin ?? '', 'base64').toString()).toContain('PLAIN-SECRET-VALUE');
    expect(await store.load()).toEqual(cred);
    expect(statSync(file).mode & 0o077).toBe(0);
  });
  it('returns null before pairing and refuses a file made another way', async () => {
    const file = join(tmp(), 'credential.json');
    expect(await new DpapiSecretStore(file, async () => '').load()).toBeNull();
    await new PlainDevSecretStore(file).save(cred);
    await expect(new DpapiSecretStore(file, async () => '').load()).rejects.toThrow(/not made on Windows/);
  });
  it('plain storage is development only and must be switched on', async () => {
    const file = join(tmp(), 'c.json');
    expect(() => createSecretStore(file, { platform: 'linux', env: {} })).toThrow(/Windows/);
    const store = createSecretStore(file, {
      platform: 'linux',
      env: { NKPS_AGENT_ALLOW_PLAIN_SECRETS: '1' },
    });
    await store.save(cred);
    expect(await store.load()).toEqual(cred);
    expect(createSecretStore(file, { platform: 'win32', run: async () => '' })).toBeInstanceOf(
      DpapiSecretStore,
    );
  });
});

describe('handler registry', () => {
  it('registers handlers, lists capabilities, refuses duplicates and bad names', () => {
    const r = new HandlerRegistry();
    r.register('print.pdf', async () => 1).register('ping', async () => 2);
    expect(r.types()).toEqual(['ping', 'print.pdf']);
    expect(r.get('ping')).toBeTypeOf('function');
    expect(r.get('nope')).toBeUndefined();
    expect(() => r.register('ping', async () => 3)).toThrow(/already/);
    expect(() => r.register('Bad Name', async () => 3)).toThrow(/Invalid/);
  });
});
