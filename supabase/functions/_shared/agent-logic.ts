// Pure helpers shared by the agent-register and agent-auth Edge Functions (no Deno or network APIs, so Vitest can test them).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

// Must match core.gen_pairing_code() in migration 0008 and PAIRING_ALPHABET in @nkps/shared.
const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function normalizePairingCode(v: string): string {
  return v.toUpperCase().replace(/[^A-Z0-9]/g, '');
}
export function isValidPairingCode(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 40) return false;
  const c = normalizePairingCode(v);
  return c.length === 10 && [...c].every((ch) => PAIRING_ALPHABET.includes(ch));
}

/** The login address used for an agent. It never receives mail. Same rule as agentLoginEmail() in @nkps/shared. */
export const agentLoginEmail = (agentId: string) => `agent-${agentId}@agents.nkps.in`;

export type RandomBytes = (length: number) => Uint8Array;
const defaultRandom: RandomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));

/** The long-lived agent credential: 256 random bits as base64url (43 characters). It is shown to the agent once. */
export function generateCredential(random: RandomBytes = defaultRandom): string {
  const bytes = random(32);
  if (bytes.length !== 32) throw new Error('Expected 32 random bytes.');
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export type Reply = { status: number; body: Record<string, unknown> };
export const reply = (status: number, body: Record<string, unknown>): Reply => ({ status, body });

/** Text fields from the agent are only ever stored, never trusted: trimmed and cut to a safe length. */
export function cleanText(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  // Control characters (below space, and DEL) become spaces.
  const t = [...v]
    .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch))
    .join('')
    .trim();
  return t ? t.slice(0, max) : undefined;
}
export function cleanCapabilities(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x): x is string => typeof x === 'string' && /^[a-z][a-z0-9_.]{1,60}$/.test(x))
    .slice(0, 50);
}
