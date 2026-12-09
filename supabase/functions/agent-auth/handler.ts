// agent-auth: an agent proves who it is (agent id + long-lived credential) and receives a short-lived access token.
// The token is a normal Supabase Auth access token for the agent's own login, so Row Level Security and Realtime
// work unchanged. A revoked agent is refused here, and also by the database on every request.
import { isUuid, reply, agentLoginEmail, type Reply } from '../_shared/agent-logic.ts';

export type AuthDeps = {
  lookup(agentId: string): Promise<{
    status: 'pending' | 'active' | 'revoked';
    branch_id: string;
    auth_user_id: string | null;
  } | null>;
  signIn(
    email: string,
    password: string,
  ): Promise<{ access_token: string; expires_in: number; expires_at: number } | null>;
  /** Keep exactly one session per agent, so hourly sign-ins never pile up in auth.sessions. */
  dropOtherSessions(accessToken: string): Promise<void>;
  /** Make the login of a revoked agent unusable for good. */
  banLogin(userId: string): Promise<void>;
};

export const NOT_REGISTERED = 'This agent is not registered. Pair it again with a new code.';
export const REVOKED = 'This agent was revoked by IT Admin.';

export async function handleAuth(body: unknown, deps: AuthDeps): Promise<Reply> {
  if (typeof body !== 'object' || body === null)
    return reply(400, { error: 'Send the agent details as JSON.' });
  const b = body as Record<string, unknown>;
  const credential = b.credential;
  if (
    !isUuid(b.agent_id) ||
    typeof credential !== 'string' ||
    credential.length < 20 ||
    credential.length > 200
  ) {
    return reply(400, { error: 'Send the agent id and credential.' });
  }
  const agentId = b.agent_id.toLowerCase();

  const agent = await deps.lookup(agentId);
  if (!agent || agent.status === 'pending' || !agent.auth_user_id) {
    return reply(401, { error: NOT_REGISTERED, code: 'unauthorized' });
  }
  if (agent.status === 'revoked') {
    await deps.banLogin(agent.auth_user_id).catch(() => undefined);
    return reply(403, { error: REVOKED, code: 'revoked' });
  }

  const session = await deps.signIn(agentLoginEmail(agentId), credential);
  if (!session) return reply(401, { error: NOT_REGISTERED, code: 'unauthorized' });
  await deps.dropOtherSessions(session.access_token).catch(() => undefined);
  return reply(200, {
    access_token: session.access_token,
    expires_in: session.expires_in,
    expires_at: session.expires_at,
    agent_id: agentId,
    branch_id: agent.branch_id,
  });
}
