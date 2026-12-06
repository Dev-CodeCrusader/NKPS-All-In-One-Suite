import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { collectLocalFiles, deploy, rollback, type SftpLike } from './deploy-core';
import { readSeedEnv } from './seed-env';

/** A strict in-memory SFTP server: renames fail onto existing paths, uploads fail without a parent folder. */
class FakeSftp implements SftpLike {
  nodes = new Map<string, string | null>([['/', null]]); // path -> file content, or null for a folder
  failPutAfter = Infinity;
  puts = 0;
  private parent = (p: string) => posix.dirname(p);
  private kids = (dir: string) => [...this.nodes.keys()].filter((k) => k !== dir && this.parent(k) === dir);
  async list(path: string) {
    return this.kids(path).map((k) => ({
      name: posix.basename(k),
      type: this.nodes.get(k) === null ? 'd' : '-',
    }));
  }
  async exists(path: string) {
    return this.nodes.has(path) ? (this.nodes.get(path) === null ? 'd' : '-') : false;
  }
  async mkdir(path: string, recursive = false) {
    if (this.nodes.has(path)) {
      if (recursive) return;
      throw new Error('exists');
    }
    if (!this.nodes.has(this.parent(path))) {
      if (recursive) await this.mkdir(this.parent(path), true);
      else throw new Error('no parent');
    }
    this.nodes.set(path, null);
  }
  async put(local: string, remote: string) {
    if (this.puts++ >= this.failPutAfter) throw new Error('connection lost');
    if (!this.nodes.has(this.parent(remote))) throw new Error(`no such folder ${this.parent(remote)}`);
    this.nodes.set(remote, `content-of:${posix.basename(local)}`);
  }
  async rename(from: string, to: string) {
    if (!this.nodes.has(from)) throw new Error(`no source ${from}`);
    if (this.nodes.has(to)) throw new Error(`destination exists ${to}`);
    if (!this.nodes.has(this.parent(to))) throw new Error(`no parent ${to}`);
    for (const k of [...this.nodes.keys()]) {
      if (k === from || k.startsWith(from + '/')) {
        const v = this.nodes.get(k)!;
        this.nodes.delete(k);
        this.nodes.set(to + k.slice(from.length), v);
      }
    }
  }
  async rmdir(path: string) {
    for (const k of [...this.nodes.keys()]) if (k === path || k.startsWith(path + '/')) this.nodes.delete(k);
  }
  files(root: string) {
    return [...this.nodes.entries()]
      .filter(([k, v]) => k.startsWith(root + '/') && v !== null)
      .map(([k]) => k.slice(root.length + 1))
      .sort();
  }
  read(path: string) {
    return this.nodes.get(path);
  }
}

function makeDist(version: string, extra: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'dist-'));
  const files: Record<string, string> = {
    'index.html': `<html>${version}</html>`,
    'sw.js': 'sw',
    'assets/app-abc.js': version,
    'icons/icon.png': 'png',
    '.htaccess': 'rules',
    ...extra,
  };
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, posix.dirname(name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return dir;
}

const ROOT = '/domains/nkps.in/public_html/suite';
let sftp: FakeSftp;
beforeEach(() => {
  sftp = new FakeSftp();
});

describe('deploy', () => {
  it('puts every file, including dot-files, in the right place on a first deploy', async () => {
    const r = await deploy(sftp, { distDir: makeDist('v1'), remoteRoot: ROOT });
    expect(r).toEqual({ files: 5, previousKept: false });
    expect(await sftp.exists(`${ROOT}/_previous`)).toBe(false);
    expect(sftp.files(ROOT)).toEqual([
      '.htaccess',
      'assets/app-abc.js',
      'icons/icon.png',
      'index.html',
      'sw.js',
    ]);
    expect(await sftp.exists(`${ROOT}/_staging`)).toBe(false);
  });
  it('keeps the previous version and swaps in the new one', async () => {
    await deploy(sftp, { distDir: makeDist('v1'), remoteRoot: ROOT });
    await deploy(sftp, { distDir: makeDist('v2', { 'assets/new-xyz.js': 'x' }), remoteRoot: ROOT });
    expect(sftp.files(ROOT).filter((f) => !f.startsWith('_previous'))).toContain('assets/new-xyz.js');
    expect(sftp.files(`${ROOT}/_previous`)).toEqual([
      '.htaccess',
      'assets/app-abc.js',
      'icons/icon.png',
      'index.html',
      'sw.js',
    ]);
    expect(sftp.read(`${ROOT}/_previous/index.html`)).toContain('index.html');
  });
  it('never touches .well-known (reserved for the Android app link file)', async () => {
    await sftp.mkdir(`${ROOT}/.well-known`, true);
    sftp.nodes.set(`${ROOT}/.well-known/assetlinks.json`, 'keep-me');
    await deploy(sftp, { distDir: makeDist('v1'), remoteRoot: ROOT });
    await deploy(sftp, { distDir: makeDist('v2'), remoteRoot: ROOT });
    expect(sftp.read(`${ROOT}/.well-known/assetlinks.json`)).toBe('keep-me');
  });
  it('leaves the live site untouched when the upload fails part-way', async () => {
    await deploy(sftp, { distDir: makeDist('v1'), remoteRoot: ROOT });
    const before = sftp.files(ROOT);
    sftp.puts = 0;
    sftp.failPutAfter = 2;
    await expect(deploy(sftp, { distDir: makeDist('v2'), remoteRoot: ROOT })).rejects.toThrow(
      'connection lost',
    );
    expect(sftp.files(ROOT).filter((f) => !f.startsWith('_staging'))).toEqual(before);
    expect(sftp.read(`${ROOT}/index.html`)).toBeDefined();
    expect(await sftp.exists(`${ROOT}/_previous`)).toBe(false);
  });
  it('refuses a build without index.html', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'empty-'));
    writeFileSync(join(dir, 'a.txt'), 'x');
    await expect(deploy(sftp, { distDir: dir, remoteRoot: ROOT })).rejects.toThrow('no index.html');
  });
  it('catches an upload that arrived incomplete', async () => {
    const original = sftp.put.bind(sftp);
    sftp.put = async (l, r) => {
      if (!r.endsWith('sw.js')) await original(l, r);
    }; // silently drops one file
    await expect(deploy(sftp, { distDir: makeDist('v1'), remoteRoot: ROOT })).rejects.toThrow(
      'Upload check failed',
    );
    expect(sftp.files(ROOT).filter((f) => !f.startsWith('_staging'))).toEqual([]);
  });
});

describe('rollback', () => {
  it('restores the previous version and keeps the bad one for inspection', async () => {
    await deploy(sftp, { distDir: makeDist('v1'), remoteRoot: ROOT });
    await deploy(sftp, { distDir: makeDist('v2', { 'assets/bad-999.js': 'bad' }), remoteRoot: ROOT });
    await rollback(sftp, { remoteRoot: ROOT });
    expect(sftp.files(ROOT).filter((f) => !f.startsWith('_failed'))).toEqual([
      '.htaccess',
      'assets/app-abc.js',
      'icons/icon.png',
      'index.html',
      'sw.js',
    ]);
    expect(sftp.files(`${ROOT}/_failed`)).toContain('assets/bad-999.js');
    expect(await sftp.exists(`${ROOT}/_previous`)).toBe(false);
  });
  it('says so plainly when there is nothing to go back to, and leaves the live site alone', async () => {
    await deploy(sftp, { distDir: makeDist('v1'), remoteRoot: ROOT });
    await expect(rollback(sftp, { remoteRoot: ROOT })).rejects.toThrow('no previous version');
    expect(sftp.files(ROOT)).toEqual([
      '.htaccess',
      'assets/app-abc.js',
      'icons/icon.png',
      'index.html',
      'sw.js',
    ]);
  });
  it('refuses an empty _previous folder rather than emptying the live site', async () => {
    await deploy(sftp, { distDir: makeDist('v1'), remoteRoot: ROOT });
    await sftp.mkdir(`${ROOT}/_previous`);
    await expect(rollback(sftp, { remoteRoot: ROOT })).rejects.toThrow('no previous version');
    expect(sftp.files(ROOT)).toContain('index.html');
  });
  it('can roll back twice in a row without losing the site', async () => {
    await deploy(sftp, { distDir: makeDist('v1'), remoteRoot: ROOT });
    await deploy(sftp, { distDir: makeDist('v2'), remoteRoot: ROOT });
    await rollback(sftp, { remoteRoot: ROOT });
    await expect(rollback(sftp, { remoteRoot: ROOT })).rejects.toThrow('no previous version');
    expect(sftp.files(ROOT)).toContain('index.html');
  });
});

describe('collectLocalFiles', () => {
  it('lists nested files with forward slashes', () => {
    expect(collectLocalFiles(makeDist('v1'))).toEqual([
      '.htaccess',
      'assets/app-abc.js',
      'icons/icon.png',
      'index.html',
      'sw.js',
    ]);
  });
});

describe('seed-admin settings', () => {
  const base = {
    SUPABASE_URL: 'https://x.supabase.co/',
    SUPABASE_SERVICE_ROLE_KEY: 'k',
    SEED_ADMIN_EMAIL: ' Admin@NKPS.in ',
    SEED_ADMIN_PASSWORD: 'long-enough-1',
  };
  it('accepts good settings and tidies them', () => {
    const r = readSeedEnv(base);
    expect(r.ok && r.value).toMatchObject({
      url: 'https://x.supabase.co',
      email: 'admin@nkps.in',
      name: 'IT Admin',
    });
  });
  it('says what is missing, without echoing secrets', () => {
    const r = readSeedEnv({ SUPABASE_URL: 'https://x.supabase.co' });
    expect(r.ok === false && r.error).toBe(
      'Missing: SUPABASE_SERVICE_ROLE_KEY, SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD.',
    );
  });
  it.each([
    ['short password', { SEED_ADMIN_PASSWORD: 'short' }],
    ['bad email', { SEED_ADMIN_EMAIL: 'nope' }],
    ['plain http url', { SUPABASE_URL: 'http://x.supabase.co' }],
  ])('rejects %s', (_n, patch) => {
    expect(readSeedEnv({ ...base, ...patch }).ok).toBe(false);
  });
});
