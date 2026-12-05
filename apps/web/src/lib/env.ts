const raw = {
  supabaseUrl: import.meta.env.VITE_SUPABASE_URL ?? '',
  supabaseAnonKey: import.meta.env.VITE_SUPABASE_ANON_KEY ?? '',
  filesWorkerUrl: (import.meta.env.VITE_FILES_WORKER_URL ?? '').replace(/\/$/, ''),
};

const missing = [
  !raw.supabaseUrl && 'VITE_SUPABASE_URL',
  !raw.supabaseAnonKey && 'VITE_SUPABASE_ANON_KEY',
  !raw.filesWorkerUrl && 'VITE_FILES_WORKER_URL',
].filter(Boolean) as string[];

export const env = raw;
/** Set when the app was built without its settings; main.tsx shows a clear screen instead of a blank page. */
export const configError = missing.length
  ? `Missing settings: ${missing.join(', ')}. See docs/DEPLOY.md.`
  : null;
