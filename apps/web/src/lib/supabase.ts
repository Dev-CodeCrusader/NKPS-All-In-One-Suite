import { createClient } from '@supabase/supabase-js';
import { env } from './env';

// Placeholders keep imports from throwing when settings are missing; main.tsx stops before any call is made.
export const supabase = createClient(
  env.supabaseUrl || 'http://localhost',
  env.supabaseAnonKey || 'missing',
  {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  },
);

/** The core schema (branches, staff, roles, files, ...). Each module uses its own schema the same way. */
export const core = () => supabase.schema('core');
