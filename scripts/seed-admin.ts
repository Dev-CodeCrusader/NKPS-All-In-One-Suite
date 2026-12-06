// Create the first IT Admin. Run once after the migrations:  pnpm seed:admin
// Needs SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD (and optionally SEED_ADMIN_NAME).
// Safe to run again: it never creates a second login or a second set of assignments.
import { createClient } from '@supabase/supabase-js';
import { readSeedEnv } from './seed-env';

const parsed = readSeedEnv(process.env);
if (!parsed.ok) {
  console.error(parsed.error);
  process.exit(1);
}
const { url, serviceKey, email, password, name } = parsed.value;

const supabase = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

let userId: string | undefined;
const created = await supabase.auth.admin.createUser({
  email,
  password,
  email_confirm: true,
  user_metadata: { full_name: name },
});
if (created.data.user) {
  userId = created.data.user.id;
} else if (/already|registered|exists/i.test(created.error?.message ?? '')) {
  for (let page = 1; !userId && page <= 20; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
    if (error || data.users.length === 0) break;
    userId = data.users.find((u) => u.email?.toLowerCase() === email)?.id;
  }
  if (!userId) {
    console.error(
      'That email already has a login, but it could not be found. Check the Supabase Auth users list.',
    );
    process.exit(1);
  }
  console.log('A login for this email already exists. Linking it as IT Admin.');
} else {
  console.error(`Could not create the login: ${created.error?.message ?? 'unknown error'}`);
  process.exit(1);
}

const { error } = await supabase
  .schema('core')
  .rpc('bootstrap_it_admin', { p_user_id: userId, p_email: email, p_full_name: name });
if (error) {
  console.error(`Could not create the IT Admin record: ${error.message}`);
  process.exit(1);
}
console.log(`IT Admin ready: ${email}. They will be asked to choose a new password at first sign-in.`);
