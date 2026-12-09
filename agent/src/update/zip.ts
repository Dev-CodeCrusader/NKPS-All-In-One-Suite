import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { unzipSync } from 'fflate';
import { UpdateRejected } from './manifest';

export type ExtractLimits = { maxEntries: number; maxTotalBytes: number; maxFileBytes: number };
export const DEFAULT_LIMITS: ExtractLimits = {
  maxEntries: 500,
  maxTotalBytes: 100 * 1024 * 1024,
  maxFileBytes: 50 * 1024 * 1024,
};

/**
 * Unpacks a release into `dest`. Refuses anything that could write outside it (“zip slip”: ../ paths, absolute
 * paths, drive letters, backslashes) and anything absurdly large (“zip bomb”). Files are written without run permission bits.
 */
export function safeExtract(zip: Uint8Array, dest: string, limits: ExtractLimits = DEFAULT_LIMITS): string[] {
  let total = 0;
  let count = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(zip, {
      filter: (f) => {
        count += 1;
        total += f.originalSize;
        if (count > limits.maxEntries) throw new UpdateRejected('The update package has too many files.');
        if (f.originalSize > limits.maxFileBytes || total > limits.maxTotalBytes)
          throw new UpdateRejected('The update package is too large when unpacked.');
        return true;
      },
    });
  } catch (e) {
    if (e instanceof UpdateRejected) throw e;
    throw new UpdateRejected('The update package could not be opened.');
  }

  const root = resolve(dest);
  const written: string[] = [];
  for (const [name, data] of Object.entries(files)) {
    if (name.endsWith('/')) continue; // directory entry
    if (
      /^([a-zA-Z]:|[\\/])/.test(name) ||
      name.includes('\\') ||
      name.split('/').some((p) => p === '..' || p === '')
    ) {
      throw new UpdateRejected(`The update package contains an unsafe path (${name.slice(0, 60)}).`);
    }
    const target = resolve(join(root, name));
    if (!target.startsWith(root + sep))
      throw new UpdateRejected('The update package contains an unsafe path.');
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data, { mode: 0o644 });
    written.push(name);
  }
  return written;
}
