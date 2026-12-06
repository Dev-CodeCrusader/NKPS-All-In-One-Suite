export type SeedEnv = { url: string; serviceKey: string; email: string; password: string; name: string };

/** Read and check the settings for scripts/seed-admin.ts. Returns plain messages, never the secrets. */
export function readSeedEnv(
  env: Record<string, string | undefined>,
): { ok: true; value: SeedEnv } | { ok: false; error: string } {
  const missing = [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'SEED_ADMIN_EMAIL',
    'SEED_ADMIN_PASSWORD',
  ].filter((k) => !env[k]);
  if (missing.length) return { ok: false, error: `Missing: ${missing.join(', ')}.` };
  const email = env.SEED_ADMIN_EMAIL!.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email))
    return { ok: false, error: 'SEED_ADMIN_EMAIL is not a valid email address.' };
  const password = env.SEED_ADMIN_PASSWORD!;
  if (password.length < 10)
    return { ok: false, error: 'SEED_ADMIN_PASSWORD must be at least 10 characters.' };
  if (!/^https:\/\//.test(env.SUPABASE_URL!))
    return { ok: false, error: 'SUPABASE_URL must start with https://.' };
  return {
    ok: true,
    value: {
      url: env.SUPABASE_URL!.replace(/\/$/, ''),
      serviceKey: env.SUPABASE_SERVICE_ROLE_KEY!,
      email,
      password,
      name: env.SEED_ADMIN_NAME?.trim() || 'IT Admin',
    },
  };
}
