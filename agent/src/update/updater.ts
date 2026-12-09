import { createHash, randomBytes, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { UpdateOutcome } from '../agent';
import type { AgentPaths } from '../config';
import { messageOf } from '../errors';
import type { Logger } from '../log';
import { readManifest, UpdateRejected } from './manifest';
import { compareVersions } from './semver';
import { pruneReleases, readState, stageRelease, writeState } from './state';
import { safeExtract } from './zip';

export type UpdaterOptions = {
  baseUrl: string;
  publicKey: KeyObject;
  currentVersion: string;
  paths: AgentPaths;
  log: Logger;
  fetchFn?: typeof fetch;
  maxPackageBytes?: number;
};

async function download(url: string, max: number, fetchFn: typeof fetch): Promise<Buffer> {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(120_000), redirect: 'follow' });
  if (!res.ok) throw new Error(`Download failed (${res.status}).`);
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > max) throw new UpdateRejected('The update package is larger than allowed.');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > max) throw new UpdateRejected('The update package is larger than allowed.');
  return buf;
}

/**
 * Looks for a newer signed release. On success the new version sits unpacked in releases/<version> and the
 * release state says "run it next, on trial". The caller then restarts the agent.
 * Never throws for “rejected” updates: those are reported so the agent can log them and carry on running.
 */
export async function checkForUpdate(o: UpdaterOptions): Promise<UpdateOutcome> {
  const fetchFn = o.fetchFn ?? fetch;
  const max = o.maxPackageBytes ?? 80 * 1024 * 1024;
  try {
    const manifestBytes = await download(`${o.baseUrl}/latest.json`, 64 * 1024, fetchFn);
    const sig = (await download(`${o.baseUrl}/latest.json.sig`, 1024, fetchFn)).toString('utf8');
    const manifest = readManifest(manifestBytes, sig, o.publicKey); // signature checked before anything else is believed

    const state = readState(o.paths.state);
    const running = state?.current ?? o.currentVersion;
    if (compareVersions(manifest.version, running) <= 0)
      return { status: 'up-to-date', version: manifest.version };
    if (state?.bad.includes(manifest.version)) {
      return {
        status: 'skipped',
        version: manifest.version,
        reason: 'This version failed to start here before.',
      };
    }
    if (state?.state === 'trial')
      return {
        status: 'skipped',
        version: manifest.version,
        reason: 'The current version has not proved itself yet.',
      };

    const pkg = await download(`${o.baseUrl}/${manifest.package.name}`, max, fetchFn);
    const sha = createHash('sha256').update(pkg).digest('hex');
    if (pkg.length !== manifest.package.size || sha !== manifest.package.sha256) {
      throw new UpdateRejected(
        'The update package does not match the signed release (it may have been tampered with).',
      );
    }

    mkdirSync(o.paths.releases, { recursive: true });
    const staging = join(o.paths.releases, `.staging-${randomBytes(4).toString('hex')}`);
    try {
      safeExtract(pkg, staging);
      if (!existsSync(join(staging, 'agent.js')))
        throw new UpdateRejected('The update package has no agent.js.');
      const final = join(o.paths.releases, manifest.version);
      rmSync(final, { recursive: true, force: true });
      renameSync(staging, final);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }

    const next = stageRelease(
      state ?? { current: o.currentVersion, previous: null, state: 'ok', starts: 0, bad: [] },
      manifest.version,
    );
    writeState(o.paths.state, next);
    pruneReleases(o.paths.releases, next);
    o.log.info('update staged', { from: running, to: manifest.version });
    return { status: 'staged', version: manifest.version };
  } catch (e) {
    if (e instanceof UpdateRejected) return { status: 'rejected', reason: e.message };
    throw new Error(`Update check failed: ${messageOf(e)}`);
  }
}
