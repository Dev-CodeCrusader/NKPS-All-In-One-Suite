// Supabase Edge Function (Deno): agent-register. Public endpoint (verify_jwt = false): the pairing code is the proof.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleRegister } from './handler.ts';

const url = Deno.env.get('SUPABASE_URL')!;
const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
  db: { schema: 'core' },
});

Deno.serve(async (req) => {
  const send = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  if (req.method !== 'POST') return send(405, { error: 'Use POST.' });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return send(400, { error: 'Send the pairing details as JSON.' });
  }
  try {
    const result = await handleRegister(body, {
      redeem: async (code) => {
        const { data, error } = await admin.rpc('agent_redeem_pairing', { p_code: code });
        if (error) throw error;
        return data ?? null;
      },
      createLogin: async ({ email, password, agentId, branchId }) => {
        const { data, error } = await admin.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
          app_metadata: { nkps_role: 'agent', agent_id: agentId, branch_id: branchId },
          user_metadata: { agent: true },
        });
        return error || !data.user ? null : { userId: data.user.id };
      },
      complete: async ({ agentId, userId, hostname, version, capabilities }) => {
        const { error } = await admin.rpc('agent_complete_registration', {
          p_agent_id: agentId,
          p_auth_user_id: userId,
          p_hostname: hostname ?? null,
          p_version: version ?? null,
          p_capabilities: capabilities,
        });
        return !error;
      },
      deleteLogin: async (userId) => {
        await admin.auth.admin.deleteUser(userId);
      },
    });
    return send(result.status, result.body);
  } catch {
    return send(500, { error: 'Pairing failed. Try again in a minute.' });
  }
});
