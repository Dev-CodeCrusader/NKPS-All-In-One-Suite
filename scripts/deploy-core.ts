import { readdirSync, statSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';

/** The few SFTP calls the deploy needs. ssh2-sftp-client satisfies this, and so does the in-memory test double. */
export interface SftpLike {
  list(path: string): Promise<{ name: string; type: string }[]>;
  exists(path: string): Promise<false | string>;
  mkdir(path: string, recursive?: boolean): Promise<unknown>;
  put(localPath: string, remotePath: string): Promise<unknown>;
  rename(from: string, to: string): Promise<unknown>;
  rmdir(path: string, recursive?: boolean): Promise<unknown>;
}

/** Folders on the host that belong to the host or to us, never to a build. */
export const PROTECTED = new Set(['_staging', '_previous', '_failed', '.well-known', 'cgi-bin']);

export function collectLocalFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const full = join(d, name);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(relative(dir, full).split(sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

async function countRemoteFiles(sftp: SftpLike, dir: string): Promise<number> {
  let n = 0;
  for (const e of await sftp.list(dir))
    n += e.type === 'd' ? await countRemoteFiles(sftp, posix.join(dir, e.name)) : 1;
  return n;
}

async function removeIfExists(sftp: SftpLike, path: string) {
  if (await sftp.exists(path)) await sftp.rmdir(path, true);
}

/** Moves the live files into `target`. Returns false (and creates nothing) when there is nothing live to keep. */
async function moveLiveInto(sftp: SftpLike, root: string, target: string): Promise<boolean> {
  const live = (await sftp.list(root)).filter((e) => !PROTECTED.has(e.name));
  if (live.length === 0) return false;
  await sftp.mkdir(target, true);
  for (const e of live) await sftp.rename(posix.join(root, e.name), posix.join(target, e.name));
  return true;
}

async function moveAllInto(sftp: SftpLike, from: string, root: string) {
  for (const e of await sftp.list(from))
    await sftp.rename(posix.join(from, e.name), posix.join(root, e.name));
}

export type DeployResult = { files: number; previousKept: boolean };

/**
 * 1. Upload the whole build to _staging and verify the file count. The live site is not touched yet, so a failed
 *    upload costs nothing.  2. Move the live files to _previous (for rollback).  3. Move the new files into place.
 * Steps 2 and 3 are renames only, so the gap is a second or two.
 */
export async function deploy(
  sftp: SftpLike,
  opts: { distDir: string; remoteRoot: string; log?: (m: string) => void },
): Promise<DeployResult> {
  const log = opts.log ?? (() => {});
  const root = opts.remoteRoot.replace(/\/$/, '');
  const staging = posix.join(root, '_staging');
  const previous = posix.join(root, '_previous');
  const files = collectLocalFiles(opts.distDir);
  if (!files.includes('index.html')) throw new Error('The build has no index.html. Refusing to deploy.');

  await sftp.mkdir(root, true);
  await removeIfExists(sftp, staging);
  await sftp.mkdir(staging, true);
  log(`Uploading ${files.length} files…`);
  const madeDirs = new Set<string>();
  for (const file of files) {
    const dir = posix.dirname(file);
    if (dir !== '.' && !madeDirs.has(dir)) {
      await sftp.mkdir(posix.join(staging, dir), true);
      madeDirs.add(dir);
    }
    await sftp.put(join(opts.distDir, ...file.split('/')), posix.join(staging, file));
  }
  const uploaded = await countRemoteFiles(sftp, staging);
  if (uploaded !== files.length)
    throw new Error(
      `Upload check failed: sent ${files.length} files, found ${uploaded}. The live site was not changed.`,
    );

  log('Switching to the new version…');
  await removeIfExists(sftp, previous);
  const previousKept = await moveLiveInto(sftp, root, previous);
  await moveAllInto(sftp, staging, root);
  await sftp.rmdir(staging, true);
  return { files: files.length, previousKept };
}

/** Put the previous build back. The build being replaced is kept in _failed for inspection. */
export async function rollback(
  sftp: SftpLike,
  opts: { remoteRoot: string; log?: (m: string) => void },
): Promise<void> {
  const log = opts.log ?? (() => {});
  const root = opts.remoteRoot.replace(/\/$/, '');
  const previous = posix.join(root, '_previous');
  const failed = posix.join(root, '_failed');
  // An empty or missing _previous means there is nothing safe to restore. Never take the live site down for that.
  if (!(await sftp.exists(previous)) || (await sftp.list(previous)).length === 0) {
    throw new Error('There is no previous version to go back to.');
  }
  log('Restoring the previous version…');
  await removeIfExists(sftp, failed);
  await moveLiveInto(sftp, root, failed);
  await moveAllInto(sftp, previous, root);
  await sftp.rmdir(previous, true);
}
