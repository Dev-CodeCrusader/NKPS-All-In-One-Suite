// Supabase Edge Function (Deno): admin-create-user.
// IT Admin only. Creates the login, then the staff row and branch assignments, as the signed-in IT Admin
// (so the audit log shows who did it). If the second step fails the new login is removed again.
// The one-time password is returned once to the IT Admin and is never logged.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { ALLOWED_ORIGINS_DEFAULT, corsHeaders, generateTempPassword, validateInput } from './logic.ts';

const allowed = (Deno.env.get('ALLOWED_ORIGINS') ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get('origin'), allowed.length ? allowed : ALLOWED_ORIGINS_DEFAULT);
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'Use POST.' });

  const authorization = req.headers.get('Authorization');
  if (!authorization) return reply(401, { error: 'Please sign in.' });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return reply(400, { error: 'Send the staff details as JSON.' });
  }
  const parsed = validateInput(body);
  if (!parsed.ok) return reply(400, { error: parsed.error });
  const input = parsed.value;

  const url = Deno.env.get('SUPABASE_URL')!;
  const caller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authorization } },
    db: { schema: 'core' },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 1. Only IT Admin. Decided by the database, using the caller's own token.
  const { data: access, error: accessError } = await caller.rpc('my_access');
  if (accessError || !access) return reply(401, { error: 'Please sign in again.' });
  if (!access.is_it_admin) return reply(403, { error: 'Only IT Admin can create staff.' });

  // 2. The login (service role is used for this one step only).
  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const password = generateTempPassword();
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email: input.email,
    password,
    email_confirm: true,
    user_metadata: { full_name: input.full_name },
  });
  if (createError || !created.user) {
    const exists = /already|registered|exists/i.test(createError?.message ?? '');
    return reply(exists ? 409 : 500, {
      error: exists ? 'A login with this email already exists.' : 'Could not create the login.',
    });
  }

  // 3. The staff row and assignments, as the IT Admin (audited under their name).
  const { data: staffId, error: staffError } = await caller.rpc('admin_create_staff', {
    p_user_id: created.user.id,
    p_full_name: input.full_name,
    p_email: input.email,
    p_phone: input.phone ?? null,
    p_employee_code: input.employee_code ?? null,
    p_assignments: input.assignments,
  });
  if (staffError || !staffId) {
    await admin.auth.admin.deleteUser(created.user.id); // roll back the login
    const duplicate = staffError?.code === '23505';
    return reply(duplicate ? 409 : 400, {
      error: duplicate
        ? 'A staff member with this email already exists.'
        : (staffError?.message ?? 'Could not create the staff member.'),
    });
  }

  return reply(201, { staff_id: staffId, user_id: created.user.id, temp_password: password });
});
