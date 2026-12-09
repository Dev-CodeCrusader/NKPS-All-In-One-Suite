export type BackoffOptions = { baseMs?: number; maxMs?: number; jitter?: number; random?: () => number };

/**
 * Exponential backoff with jitter: 1 s, 2 s, 4 s ... capped at 5 minutes, each stretched or shrunk by up to 20 %
 * so a whole school of agents never retries in the same second. `failures` counts from 1.
 */
export function backoffDelay(failures: number, o: BackoffOptions = {}): number {
  const { baseMs = 1000, maxMs = 300_000, jitter = 0.2, random = Math.random } = o;
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, Math.min(failures, 30) - 1));
  const spread = exp * jitter * (random() * 2 - 1);
  return Math.max(0, Math.round(Math.min(maxMs, exp + spread)));
}

/** A sleep that ends early when the signal aborts (never rejects). */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}
