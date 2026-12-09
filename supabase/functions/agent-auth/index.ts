// Supabase Edge Function (Deno): agent-auth. Public endpoint (verify_jwt = false): the agent's credential is the proof.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleAuth } from './handler.ts';

const url = Deno.env.get('SUPABASE_URL')!;
const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  ...opts,
  db: { schema: 'core' },
});
const anon = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, opts);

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
    return send(400, { error: 'Send the agent details as JSON.' });
  }
  try {
    const result = await handleAuth(body, {
      lookup: async (agentId) => {
        const { data, error } = await admin.rpc('agent_lookup', { p_agent_id: agentId });
        if (error) throw error;
        return data ?? null;
      },
      signIn: async (email, password) => {
        const { data, error } = await anon.auth.signInWithPassword({ email, password });
        if (error || !data.session) return null;
        const s = data.session;
        return {
          access_token: s.access_token,
          expires_in: s.expires_in,
          expires_at: s.expires_at ?? Math.floor(Date.now() / 1000) + s.expires_in,
        };
      },
      dropOtherSessions: async (token) => {
        await admin.auth.admin.signOut(token, 'others');
      },
      banLogin: async (userId) => {
        await admin.auth.admin.updateUserById(userId, { ban_duration: '876000h' });
      },
    });
    return send(result.status, result.body);
  } catch {
    return send(500, { error: 'Could not sign in. Try again in a minute.' });
  }
});
