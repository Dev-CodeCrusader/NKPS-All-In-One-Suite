import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, type CliContext } from '../src/cli';
import { agentPaths } from '../src/config';
import { PlainDevSecretStore } from '../src/secrets';
import { readState } from '../src/update/state';
import { UPDATE_EXIT_CODE } from '../src/version';
import { generateSigningKeys, makeAppZip, makeManifest, signBytes } from '../scripts/release-lib';
import { FakeCloud } from './helpers';

function setup(config: Record<string, unknown> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'nkps-cli-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'anon-key-123', ...config }),
  );
  const lines: string[] = [];
  const store = new PlainDevSecretStore(agentPaths(home).credential);
  const ctx: CliContext = { home, version: '1.0.0', out: (l) => lines.push(l), store, handleSignals: false };
  return { home, lines, store, ctx, say: () => lines.join('\n') };
}
const reply = (status: number, body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('cli', () => {
  it('prints the version and help, and refuses unknown commands', async () => {
    const { ctx, say } = setup();
    expect(await cli(['version'], ctx)).toBe(0);
    expect(say()).toBe('1.0.0');
    expect(await cli(['help'], ctx)).toBe(0);
    expect(await cli(['dance'], ctx)).toBe(2);
    expect(say()).toContain('Unknown command');
  });

  it('register: sends the code and saves the credential on success', async () => {
    const { ctx, store, say } = setup();
    let sent: { url: string; body: Record<string, unknown> } | undefined;
    ctx.fetchFn = (async (url: string, init: RequestInit) => {
      sent = { url, body: JSON.parse(String(init.body)) };
      return new Response(
        JSON.stringify({
          agent_id: 'a-1',
          branch_id: 'b-1',
          name: 'Front office',
          credential: 'C'.repeat(43),
        }),
        { status: 201 },
      );
    }) as unknown as typeof fetch;
    expect(await cli(['register', '--code', 'ABCDE-FGH23'], ctx)).toBe(0);
    expect(sent?.url).toBe('https://x.supabase.co/functions/v1/agent-register');
    expect(sent?.body).toMatchObject({
      pairing_code: 'ABCDE-FGH23',
      version: '1.0.0',
      capabilities: ['ping'],
    });
    expect(await store.load()).toMatchObject({
      agentId: 'a-1',
      name: 'Front office',
      credential: 'C'.repeat(43),
    });
    expect(say()).toContain('Paired as “Front office”');
    expect(say()).not.toContain('CCCCC'); // the credential is never printed
  });

  it('register: shows the portal’s message and saves nothing when the code is refused', async () => {
    const { ctx, store, say } = setup();
    ctx.fetchFn = reply(401, {
      error: 'This pairing code is not valid or has expired. Ask IT Admin for a new one.',
    });
    expect(await cli(['register', '--code', 'ABCDE-FGH23'], ctx)).toBe(1);
    expect(say()).toContain('has expired');
    expect(await store.load()).toBeNull();
  });

  it('register: asks for the code, and explains a network problem', async () => {
    const { ctx, say } = setup();
    expect(await cli(['register'], ctx)).toBe(2);
    ctx.fetchFn = (async () => {
      throw new Error('getaddrinfo ENOTFOUND');
    }) as unknown as typeof fetch;
    expect(await cli(['register', '--code', 'ABCDE-FGH23'], ctx)).toBe(1);
    expect(say()).toContain('Cannot reach the portal');
  });

  it('status: tells whether the computer is paired', async () => {
    const { ctx, store, say } = setup();
    expect(await cli(['status'], ctx)).toBe(1);
    expect(say()).toContain('Paired:   no');
    await store.save({
      agentId: 'a',
      branchId: 'b',
      name: 'Staff room',
      credential: 'x',
      registeredAt: 'now',
    });
    expect(await cli(['status'], ctx)).toBe(0);
    expect(say()).toContain('yes, as “Staff room”');
  });

  it('a missing or broken config.json gives a plain message, not a crash', async () => {
    const { ctx, home, say } = setup();
    writeFileSync(join(home, 'config.json'), '{nope');
    expect(await cli(['status', 'x'], ctx)).toBeGreaterThanOrEqual(0);
    expect(await cli(['run'], ctx)).toBe(1);
    expect(say()).toContain('config.json is not valid JSON');
  });

  it('run: refuses to start when the computer has not been paired', async () => {
    const { ctx, home } = setup();
    expect(await cli(['run'], ctx)).toBe(2);
    expect(readFileSync(join(home, 'logs/agent.log'), 'utf8')).toContain('not paired');
  });

  it('run: exits with the “restart me” code when a signed update was installed, and the new version is on trial', async () => {
    const keys = generateSigningKeys();
    const zip = makeAppZip({ 'agent.js': 'new bundle' });
    const { name, json } = makeManifest('1.1.0', zip);
    const manifest = new TextEncoder().encode(json);
    const files: Record<string, Uint8Array | string> = {
      'latest.json': manifest,
      'latest.json.sig': signBytes(keys.privateKeyPem, manifest),
      [name]: zip,
    };
    const { ctx, store, home } = setup({ releaseBaseUrl: 'https://rel.example.test/agent' });
    mkdirSync(join(home, 'releases/1.0.0'), { recursive: true });
    await store.save({
      agentId: 'a',
      branchId: 'b',
      name: 'Front office',
      credential: 'secret-credential-value-123',
      registeredAt: 'now',
    });
    const cloud = new FakeCloud();
    Object.assign(ctx, {
      makeCloud: () => cloud,
      updateKey: keys.publicKey,
      updateFirstDelayMs: 30,
      msPerSecond: 20,
      fetchFn: (async (u: string) => {
        const f = files[String(u).split('/').pop() as string];
        return f ? new Response(f as BodyInit) : new Response('', { status: 404 });
      }) as unknown as typeof fetch,
    });
    expect(await cli(['run'], ctx)).toBe(UPDATE_EXIT_CODE);
    expect(readState(agentPaths(home).state)).toMatchObject({
      current: '1.1.0',
      previous: '1.0.0',
      state: 'trial',
    });
    expect(readFileSync(join(home, 'logs/agent.log'), 'utf8')).not.toContain('secret-credential-value-123');
  });

  it('check-update says plainly when updates are switched off', async () => {
    const { ctx, say } = setup();
    ctx.updateKey = null;
    expect(await cli(['check-update'], ctx)).toBe(1);
    expect(say()).toContain('switched off');
  });
});
