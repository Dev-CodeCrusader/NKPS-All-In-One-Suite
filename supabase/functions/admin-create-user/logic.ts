// Pure logic for the admin-create-user Edge Function (no Deno or network APIs, so it is unit-tested with Vitest).

export type AssignmentInput = {
  branch_id: string;
  role_key: string;
  designation?: string;
  active_from?: string;
  active_to?: string;
};

export type CreateUserInput = {
  email: string;
  full_name: string;
  phone?: string;
  employee_code?: string;
  assignments: AssignmentInput[];
};

export type Validation = { ok: true; value: CreateUserInput } | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ROLE_KEY = /^[a-z][a-z0-9_]{1,40}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PHONE = /^[+0-9][0-9 ()-]{5,19}$/;

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v.trim() : undefined;
}

export function validateInput(body: unknown): Validation {
  if (typeof body !== 'object' || body === null)
    return { ok: false, error: 'Send the staff details as JSON.' };
  const b = body as Record<string, unknown>;

  const email = str(b.email)?.toLowerCase();
  if (!email || !EMAIL.test(email) || email.length > 200)
    return { ok: false, error: 'Enter a valid email address.' };

  const full_name = str(b.full_name);
  if (!full_name || full_name.length > 120)
    return { ok: false, error: 'Enter the full name (up to 120 characters).' };

  const phone = str(b.phone) || undefined;
  if (phone && !PHONE.test(phone)) return { ok: false, error: 'Enter a valid phone number.' };

  const employee_code = str(b.employee_code) || undefined;
  if (employee_code && employee_code.length > 40)
    return { ok: false, error: 'The employee code is too long.' };

  if (!Array.isArray(b.assignments) || b.assignments.length < 1 || b.assignments.length > 10) {
    return { ok: false, error: 'Add at least one branch and role.' };
  }
  const seen = new Set<string>();
  const assignments: AssignmentInput[] = [];
  for (const raw of b.assignments) {
    if (typeof raw !== 'object' || raw === null)
      return { ok: false, error: 'Each assignment needs a branch and a role.' };
    const a = raw as Record<string, unknown>;
    const branch_id = str(a.branch_id);
    const role_key = str(a.role_key);
    if (!branch_id || !UUID.test(branch_id))
      return { ok: false, error: 'Choose a branch for every assignment.' };
    if (!role_key || !ROLE_KEY.test(role_key))
      return { ok: false, error: 'Choose a role for every assignment.' };
    const dedupe = `${branch_id}:${role_key}`;
    if (seen.has(dedupe)) return { ok: false, error: 'The same branch and role is listed twice.' };
    seen.add(dedupe);

    const active_from = str(a.active_from) || undefined;
    const active_to = str(a.active_to) || undefined;
    if ((active_from && !DATE.test(active_from)) || (active_to && !DATE.test(active_to))) {
      return { ok: false, error: 'Dates must look like 2026-04-01.' };
    }
    if (active_from && active_to && active_to < active_from)
      return { ok: false, error: 'The end date is before the start date.' };
    const designation = str(a.designation) || undefined;
    if (designation && designation.length > 80) return { ok: false, error: 'The designation is too long.' };
    assignments.push({ branch_id: branch_id.toLowerCase(), role_key, designation, active_from, active_to });
  }
  return { ok: true, value: { email, full_name, phone, employee_code, assignments } };
}

// No look-alike characters (0/O, 1/l/I) so the password is easy to read out and type.
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnpqrstuvwxyz';
const DIGIT = '23456789';
const SYMBOL = '!@#$%&*?';

export type RandomBytes = (length: number) => Uint8Array;
const defaultRandom: RandomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));

// Uniform integer in [0, max) by rejection sampling, so there is no modulo bias.
function randomInt(max: number, random: RandomBytes): number {
  const limit = 256 - (256 % max);
  for (;;) {
    for (const byte of random(16)) if (byte < limit) return byte % max;
  }
}

function pick(chars: string, random: RandomBytes): string {
  return chars[randomInt(chars.length, random)] as string;
}

/** A one-time password the IT Admin hands over. The person must change it at first login. */
export function generateTempPassword(length = 14, random: RandomBytes = defaultRandom): string {
  if (length < 10) throw new Error('Temporary passwords must be at least 10 characters.');
  const all = UPPER + LOWER + DIGIT + SYMBOL;
  const chars = [pick(UPPER, random), pick(LOWER, random), pick(DIGIT, random), pick(SYMBOL, random)];
  while (chars.length < length) chars.push(pick(all, random));
  // Fisher-Yates shuffle so the guaranteed characters are not always first.
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const k = randomInt(i + 1, random);
    [chars[i], chars[k]] = [chars[k] as string, chars[i] as string];
  }
  return chars.join('');
}

export const ALLOWED_ORIGINS_DEFAULT = ['https://suite.nkps.in', 'http://localhost:5173'];

export function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  const ok = origin && allowed.includes(origin) ? origin : (allowed[0] ?? '');
  return {
    'Access-Control-Allow-Origin': ok,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}
