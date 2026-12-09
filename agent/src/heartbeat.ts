import { statfs } from 'node:fs/promises';
import { hostname } from 'node:os';

export type HeartbeatStatus = {
  hostname: string;
  version: string;
  capabilities: string[];
  free_disk_bytes: number | null;
};

export async function collectStatus(
  version: string,
  capabilities: string[],
  diskPath: string,
): Promise<HeartbeatStatus> {
  let free: number | null = null;
  try {
    const s = await statfs(diskPath);
    free = Number(s.bavail) * Number(s.bsize);
  } catch {
    /* unknown is fine; the portal shows a dash */
  }
  return { hostname: hostname(), version, capabilities, free_disk_bytes: free };
}
