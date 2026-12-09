import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { compareVersions, isVersion } from './semver';

/**
 * Which release folder runs, and whether the newest one has proved itself yet.
 *   state "trial": a new version that has not yet reported to the portal. If it is started more than
 *   MAX_TRIAL_STARTS times without doing so (it keeps crashing), the previous version comes back and the bad one is never tried again.
 */
export type ReleaseState = {
  current: string;
  previous: string | null;
  state: 'ok' | 'trial';
  starts: number;
  bad: string[];
};

export const MAX_TRIAL_STARTS = 3;

export function readState(file: string): ReleaseState | null {
  try {
    const s = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as Partial<ReleaseState>;
    if (!isVersion(s.current)) return null;
    return {
      current: s.current,
      previous: isVersion(s.previous) ? s.previous : null,
      state: s.state === 'trial' ? 'trial' : 'ok',
      starts: Number.isInteger(s.starts) ? (s.starts as number) : 0,
      bad: Array.isArray(s.bad) ? s.bad.filter(isVersion) : [],
    };
  } catch {
    return null;
  }
}

/** Write to a temporary file, then rename: a power cut never leaves half a file. */
export function writeState(file: string, s: ReleaseState): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2));
  renameSync(tmp, file);
}

/** The newest release folder on disk, used the very first time (the installer puts one there). */
export function newestRelease(releasesDir: string): string | null {
  if (!existsSync(releasesDir)) return null;
  const versions = readdirSync(releasesDir).filter(
    (d) => isVersion(d) && existsSync(join(releasesDir, d, 'agent.js')),
  );
  return versions.sort(compareVersions).at(-1) ?? null;
}

/** Called each time the service starts. Decides which version to run and counts trial starts. */
export function beginStart(s: ReleaseState): { state: ReleaseState; rolledBackFrom: string | null } {
  if (s.state !== 'trial') return { state: s, rolledBackFrom: null };
  if (s.starts >= MAX_TRIAL_STARTS && s.previous) {
    return {
      state: {
        current: s.previous,
        previous: null,
        state: 'ok',
        starts: 0,
        bad: [...new Set([...s.bad, s.current])],
      },
      rolledBackFrom: s.current,
    };
  }
  return { state: { ...s, starts: s.starts + 1 }, rolledBackFrom: null };
}

/** The new version reported to the portal successfully: it is the good one now. */
export function markHealthy(s: ReleaseState): ReleaseState {
  return s.state === 'ok' && s.starts === 0 ? s : { ...s, state: 'ok', starts: 0 };
}

/** A verified package is now on disk: next start runs it (on trial); the one that ran until now is kept for rollback. */
export function stageRelease(s: ReleaseState, version: string): ReleaseState {
  return { current: version, previous: s.current, state: 'trial', starts: 0, bad: s.bad };
}

/** Keep only the running and the previous release on disk. */
export function pruneReleases(releasesDir: string, s: ReleaseState): void {
  if (!existsSync(releasesDir)) return;
  for (const d of readdirSync(releasesDir)) {
    if (d === s.current || d === s.previous) continue;
    rmSync(join(releasesDir, d), { recursive: true, force: true });
  }
}
