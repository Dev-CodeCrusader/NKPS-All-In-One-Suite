import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { agentPaths } from '../src/config';
import { silentLogger } from '../src/log';
import { publicKeyFromBase64, readManifest, UpdateRejected, verifySignature } from '../src/update/manifest';
import { compareVersions, isVersion, parseVersion } from '../src/update/semver';
import {
  beginStart,
  markHealthy,
  MAX_TRIAL_STARTS,
  newestRelease,
  pruneReleases,
  readState,
  stageRelease,
  writeState,
  type ReleaseState,
} from '../src/update/state';
import { checkForUpdate } from '../src/update/updater';
import { safeExtract } from '../src/update/zip';
import { generateSigningKeys, makeAppZip, makeManifest, signBytes } from '../scripts/release-lib';

const tmp = () => mkdtempSync(join(tmpdir(), 'nkps-upd-'));
const keys = generateSigningKeys();
const otherKeys = generateSigningKeys();
const text = (s: string) => new TextEncoder().encode(s);

describe('versions', () => {
  it('compares numerically, not as text', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('2.0.0', '10.0.0')).toBeLessThan(0);
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('junk', '0.0.1')).toBeLessThan(0);
  });
  it('accepts plain x.y.z only', () => {
    expect(parseVersion('1.2.3')).toEqual([1, 2, 3]);
    for (const bad of ['1.2', '1.2.3-beta', 'v1.2.3', '1.2.3.4', '', '../1.0.0'])
      expect(isVersion(bad)).toBe(false);
  });
});

describe('release signature', () => {
  const body = text(makeManifest('1.1.0', makeAppZip({ 'agent.js': 'x' })).json);
  const key = publicKeyFromBase64(keys.publicKey);
  it('accepts a signature from the release key', () => {
    expect(verifySignature(body, signBytes(keys.privateKeyPem, body), key)).toBe(true);
  });
  it('rejects another key, changed bytes, and rubbish', () => {
    expect(verifySignature(body, signBytes(otherKeys.privateKeyPem, body), key)).toBe(false);
    const sig = signBytes(keys.privateKeyPem, body);
    expect(verifySignature(text(new TextDecoder().decode(body).replace('1.1.0', '9.9.9')), sig, key)).toBe(
      false,
    );
    expect(verifySignature(body, 'not base64!', key)).toBe(false);
    expect(verifySignature(body, '', key)).toBe(false);
  });
  it('rejects a malformed public key', () => {
    expect(() => publicKeyFromBase64('AAAA')).toThrow(UpdateRejected);
  });
  it('checks the signature before it believes anything in the manifest', () => {
    const forged = text(
      JSON.stringify({
        format: 1,
        version: '9.9.9',
        released_at: 'x',
        package: { name: 'a.zip', sha256: 'a'.repeat(64), size: 1 },
      }),
    );
    expect(() => readManifest(forged, signBytes(otherKeys.privateKeyPem, forged), key)).toThrow(/signature/);
  });
  it.each([
    ['a package path with a folder', { package: { name: '../evil.zip' } }],
    ['a package that is not a zip', { package: { name: 'evil.exe' } }],
    ['a bad version', { version: '1.0' }],
    ['a bad hash', { package: { sha256: 'xyz' } }],
    ['a zero size', { package: { size: 0 } }],
    ['another format number', { format: 2 }],
  ])('rejects a signed manifest with %s', (_n, patch) => {
    const m = JSON.parse(new TextDecoder().decode(body));
    const bad = text(
      JSON.stringify({
        ...m,
        ...patch,
        package: { ...m.package, ...(patch as { package?: object }).package },
      }),
    );
    expect(() => readManifest(bad, signBytes(keys.privateKeyPem, bad), key)).toThrow(UpdateRejected);
  });
});

describe('safe unpacking', () => {
  it('unpacks files into the folder', () => {
    const dest = tmp();
    safeExtract(zipSync({ 'agent.js': text('a'), 'lib/x.js': text('b') }), dest);
    expect(readFileSync(join(dest, 'lib/x.js'), 'utf8')).toBe('b');
  });
  it.each([
    ['going up a folder', '../outside.txt'],
    ['going up from inside', 'a/../../outside.txt'],
    ['an absolute path', '/etc/outside.txt'],
    ['a Windows drive path', 'C:/Windows/outside.txt'],
    ['backslashes', 'a\\..\\..\\outside.txt'],
    ['an empty name part', 'a//b.txt'],
  ])('refuses a package with %s and writes nothing outside', (_n, name) => {
    const base = tmp();
    const dest = join(base, 'dest');
    mkdirSync(dest);
    expect(() => safeExtract(zipSync({ 'ok.txt': text('1'), [name]: text('x') }), dest)).toThrow(
      UpdateRejected,
    );
    expect(existsSync(join(base, 'outside.txt'))).toBe(false);
  });
  it('refuses too many files, too large contents, and rubbish', () => {
    const dest = tmp();
    const many = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`f${i}.txt`, text('x')]));
    expect(() =>
      safeExtract(zipSync(many), dest, { maxEntries: 5, maxTotalBytes: 1e6, maxFileBytes: 1e6 }),
    ).toThrow(/too many/);
    expect(() =>
      safeExtract(zipSync({ 'big.bin': new Uint8Array(5000) }), dest, {
        maxEntries: 5,
        maxTotalBytes: 1000,
        maxFileBytes: 1e6,
      }),
    ).toThrow(/too large/);
    expect(() => safeExtract(text('this is not a zip file'), dest)).toThrow(/could not be opened/);
  });
});

describe('release state and rollback', () => {
  const ok: ReleaseState = { current: '1.0.0', previous: null, state: 'ok', starts: 0, bad: [] };
  it('a healthy install starts as it is', () => {
    expect(beginStart(ok)).toEqual({ state: ok, rolledBackFrom: null });
  });
  it('a new version is on trial; it is confirmed once it reports to the portal', () => {
    const staged = stageRelease(ok, '1.1.0');
    expect(staged).toEqual({ current: '1.1.0', previous: '1.0.0', state: 'trial', starts: 0, bad: [] });
    expect(beginStart(staged).state.starts).toBe(1);
    expect(markHealthy(beginStart(staged).state)).toMatchObject({
      state: 'ok',
      starts: 0,
      current: '1.1.0',
      previous: '1.0.0',
    });
  });
  it('a version that keeps failing is rolled back after the allowed starts, and never tried again', () => {
    let s = stageRelease(ok, '1.1.0');
    for (let i = 1; i <= MAX_TRIAL_STARTS; i++) {
      const r = beginStart(s);
      expect(r.rolledBackFrom).toBeNull();
      expect(r.state.current).toBe('1.1.0');
      s = r.state;
    }
    const r = beginStart(s);
    expect(r.rolledBackFrom).toBe('1.1.0');
    expect(r.state).toEqual({ current: '1.0.0', previous: null, state: 'ok', starts: 0, bad: ['1.1.0'] });
  });
  it('with nothing to go back to, the trial just carries on', () => {
    const r = beginStart({ ...ok, state: 'trial', starts: 9 });
    expect(r.rolledBackFrom).toBeNull();
  });
  it('is saved atomically and a damaged file counts as no state', () => {
    const f = join(tmp(), 'state.json');
    writeState(f, stageRelease(ok, '1.2.0'));
    expect(readState(f)).toMatchObject({ current: '1.2.0', state: 'trial' });
    expect(readdirSync(join(f, '..')).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    writeFileSync(f, '{broken');
    expect(readState(f)).toBeNull();
    writeFileSync(f, JSON.stringify({ current: '../../etc' }));
    expect(readState(f)).toBeNull();
  });
  it('keeps only the running and the previous release on disk', () => {
    const dir = tmp();
    for (const v of ['1.0.0', '1.1.0', '1.2.0', '1.3.0']) {
      mkdirSync(join(dir, v));
      writeFileSync(join(dir, v, 'agent.js'), '');
    }
    pruneReleases(dir, { current: '1.3.0', previous: '1.2.0', state: 'trial', starts: 0, bad: [] });
    expect(readdirSync(dir).sort()).toEqual(['1.2.0', '1.3.0']);
    expect(newestRelease(dir)).toBe('1.3.0');
    expect(newestRelease(join(dir, 'missing'))).toBeNull();
  });
});

// ---- the whole update check, against a pretend web server -------------------------------------------------------
const BASE = 'https://releases.example.test/agent';
type Files = Record<string, Uint8Array | string>;
function server(files: Files): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const name = String(input).replace(`${BASE}/`, '');
    const f = files[name];
    if (f === undefined) return new Response('not found', { status: 404 });
    const body = typeof f === 'string' ? f : f;
    return new Response(body as BodyInit, { status: 200 });
  }) as typeof fetch;
}
function release(version: string, agentJs = 'console.log("hi")', signWith = keys.privateKeyPem) {
  const zip = makeAppZip({ 'agent.js': agentJs, 'package.json': '{"type":"commonjs"}' });
  const { name, json } = makeManifest(version, zip);
  const bytes = text(json);
  return {
    files: { 'latest.json': bytes, 'latest.json.sig': signBytes(signWith, bytes), [name]: zip } as Files,
    zip,
    name,
  };
}
function setup(current = '1.0.0', state?: ReleaseState) {
  const home = tmp();
  const paths = agentPaths(home);
  mkdirSync(join(paths.releases, current), { recursive: true });
  writeFileSync(join(paths.releases, current, 'agent.js'), 'old');
  if (state) writeState(paths.state, state);
  return { paths };
}
const run = (paths: ReturnType<typeof agentPaths>, files: Files, current = '1.0.0', key = keys.publicKey) =>
  checkForUpdate({
    baseUrl: BASE,
    publicKey: publicKeyFromBase64(key),
    currentVersion: current,
    paths,
    log: silentLogger,
    fetchFn: server(files),
  });

describe('checking for an update', () => {
  it('installs a newer signed release next to the old one, on trial', async () => {
    const { paths } = setup();
    const r = release('1.1.0', 'console.log("new")');
    expect(await run(paths, r.files)).toEqual({ status: 'staged', version: '1.1.0' });
    expect(readFileSync(join(paths.releases, '1.1.0/agent.js'), 'utf8')).toBe('console.log("new")');
    expect(readFileSync(join(paths.releases, '1.0.0/agent.js'), 'utf8')).toBe('old'); // kept for rollback
    expect(readState(paths.state)).toEqual({
      current: '1.1.0',
      previous: '1.0.0',
      state: 'trial',
      starts: 0,
      bad: [],
    });
    expect(readdirSync(paths.releases).filter((n) => n.startsWith('.staging'))).toEqual([]);
  });
  it('does nothing when already up to date', async () => {
    const { paths } = setup('1.1.0');
    expect((await run(paths, release('1.1.0').files, '1.1.0')).status).toBe('up-to-date');
    expect(readState(paths.state)).toBeNull();
  });
  it('ignores an older signed release (so an old manifest cannot be replayed to downgrade)', async () => {
    const { paths } = setup('1.2.0');
    expect((await run(paths, release('1.1.0').files, '1.2.0')).status).toBe('up-to-date');
    expect(existsSync(join(paths.releases, '1.1.0'))).toBe(false);
  });
  it('refuses a release signed with a different key', async () => {
    const { paths } = setup();
    const r = await run(paths, release('1.1.0', 'evil', otherKeys.privateKeyPem).files);
    expect(r).toMatchObject({ status: 'rejected' });
    expect(r.reason).toMatch(/signature/);
    expect(existsSync(join(paths.releases, '1.1.0'))).toBe(false);
    expect(readState(paths.state)).toBeNull();
  });
  it('refuses a package that was swapped after signing', async () => {
    const { paths } = setup();
    const good = release('1.1.0');
    const evil = release('1.1.0', 'console.log("EVIL")');
    const files = { ...good.files, [good.name]: evil.zip }; // good manifest + signature, evil package
    const r = await run(paths, files);
    expect(r).toMatchObject({ status: 'rejected' });
    expect(r.reason).toMatch(/does not match the signed release/);
    expect(existsSync(join(paths.releases, '1.1.0'))).toBe(false);
  });
  it('refuses a manifest that was edited after signing', async () => {
    const { paths } = setup();
    const r = release('1.1.0');
    const edited = new TextDecoder().decode(r.files['latest.json'] as Uint8Array).replace('1.1.0', '1.9.0');
    expect((await run(paths, { ...r.files, 'latest.json': edited })).status).toBe('rejected');
  });
  it('refuses a signed package that tries to write outside its folder', async () => {
    const { paths } = setup();
    const zip = zipSync({ 'agent.js': text('x'), '../../escaped.txt': text('x') });
    const { name, json } = makeManifest('1.1.0', zip);
    const bytes = text(json);
    const r = await run(paths, {
      'latest.json': bytes,
      'latest.json.sig': signBytes(keys.privateKeyPem, bytes),
      [name]: zip,
    });
    expect(r.status).toBe('rejected');
    expect(existsSync(join(paths.home, '..', 'escaped.txt'))).toBe(false);
    expect(readdirSync(paths.releases)).toEqual(['1.0.0']); // nothing half-installed left behind
  });
  it('refuses a package without agent.js', async () => {
    const { paths } = setup();
    const zip = makeAppZip({ 'readme.txt': 'hello' });
    const { name, json } = makeManifest('1.1.0', zip);
    const bytes = text(json);
    const r = await run(paths, {
      'latest.json': bytes,
      'latest.json.sig': signBytes(keys.privateKeyPem, bytes),
      [name]: zip,
    });
    expect(r).toMatchObject({ status: 'rejected', reason: expect.stringContaining('agent.js') });
    expect(readdirSync(paths.releases)).toEqual(['1.0.0']);
  });
  it('refuses a package larger than allowed', async () => {
    const { paths } = setup();
    const r = release('1.1.0');
    const res = await checkForUpdate({
      baseUrl: BASE,
      publicKey: publicKeyFromBase64(keys.publicKey),
      currentVersion: '1.0.0',
      paths,
      log: silentLogger,
      fetchFn: server(r.files),
      maxPackageBytes: 10,
    });
    expect(res.status).toBe('rejected');
  });
  it('skips a version that already failed to start here', async () => {
    const { paths } = setup('1.0.0', {
      current: '1.0.0',
      previous: null,
      state: 'ok',
      starts: 0,
      bad: ['1.1.0'],
    });
    expect((await run(paths, release('1.1.0').files)).status).toBe('skipped');
  });
  it('waits while a new version is still on trial', async () => {
    const { paths } = setup('1.1.0', {
      current: '1.1.0',
      previous: '1.0.0',
      state: 'trial',
      starts: 1,
      bad: [],
    });
    expect((await run(paths, release('1.2.0').files, '1.1.0')).status).toBe('skipped');
  });
  it('reports a network problem as an error to retry later, not as a bad update', async () => {
    const { paths } = setup();
    await expect(run(paths, {})).rejects.toThrow(/Update check failed/);
    expect(readState(paths.state)).toBeNull();
  });
  it('a later release removes releases older than the previous one', async () => {
    const { paths } = setup();
    await run(paths, release('1.1.0').files);
    writeState(paths.state, markHealthy(readState(paths.state) as ReleaseState));
    await run(paths, release('1.2.0').files, '1.1.0');
    expect(readdirSync(paths.releases).sort()).toEqual(['1.1.0', '1.2.0']);
  });
});
