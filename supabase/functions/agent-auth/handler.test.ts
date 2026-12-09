import { describe, expect, it, vi } from 'vitest';
import { handleAuth, NOT_REGISTERED, REVOKED, type AuthDeps } from './handler.ts';

const ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const CRED = 'x'.repeat(43);
const SESSION = { access_token: 'jwt.token.value', expires_in: 3600, expires_at: 1_800_000_000 };

function deps(over: Partial<AuthDeps> = {}) {
  const calls = {
    lookup: vi.fn(async () => ({ status: 'active' as const, branch_id: 'branch-1', auth_user_id: 'user-1' })),
    signIn: vi.fn(async () => SESSION),
    dropOtherSessions: vi.fn(async () => undefined),
    banLogin: vi.fn(async () => undefined),
  };
  return { ...calls, ...over, calls } as unknown as AuthDeps & { calls: typeof calls };
}

describe('agent-auth', () => {
  it.each([
    ['text', 'x'],
    ['no id', { credential: CRED }],
    ['bad id', { agent_id: 'abc', credential: CRED }],
    ['no credential', { agent_id: ID }],
    ['short credential', { agent_id: ID, credential: 'abc' }],
  ])('refuses %s', async (_n, body) => {
    const d = deps();
    expect((await handleAuth(body, d)).status).toBe(400);
    expect(d.calls.lookup).not.toHaveBeenCalled();
  });

  it('signs a registered agent in and returns only what it needs', async () => {
    const d = deps();
    const r = await handleAuth({ agent_id: ID.toUpperCase(), credential: CRED }, d);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ...SESSION, agent_id: ID, branch_id: 'branch-1' });
    expect(JSON.stringify(r.body)).not.toContain(CRED);
    expect(d.calls.signIn).toHaveBeenCalledWith(`agent-${ID}@agents.nkps.in`, CRED);
    expect(d.calls.dropOtherSessions).toHaveBeenCalledWith('jwt.token.value');
  });

  it('does not fail the sign-in if tidying old sessions fails', async () => {
    const d = deps({
      dropOtherSessions: vi.fn(async () => {
        throw new Error('x');
      }),
    });
    expect((await handleAuth({ agent_id: ID, credential: CRED }, d)).status).toBe(200);
  });

  it('refuses an unknown agent', async () => {
    const d = deps({ lookup: vi.fn(async () => null) });
    const r = await handleAuth({ agent_id: ID, credential: CRED }, d);
    expect(r).toEqual({ status: 401, body: { error: NOT_REGISTERED, code: 'unauthorized' } });
    expect(d.calls.signIn).not.toHaveBeenCalled();
  });

  it('refuses an agent that has not finished pairing', async () => {
    const d = deps({
      lookup: vi.fn(async () => ({ status: 'pending' as const, branch_id: 'b', auth_user_id: null })),
    });
    expect((await handleAuth({ agent_id: ID, credential: CRED }, d)).status).toBe(401);
    expect(d.calls.signIn).not.toHaveBeenCalled();
  });

  it('refuses a wrong credential with the same answer as an unknown agent', async () => {
    const d = deps({ signIn: vi.fn(async () => null) });
    const r = await handleAuth({ agent_id: ID, credential: CRED }, d);
    expect(r).toEqual({ status: 401, body: { error: NOT_REGISTERED, code: 'unauthorized' } });
    expect(d.calls.dropOtherSessions).not.toHaveBeenCalled();
  });

  it('refuses a revoked agent without signing in, and locks its login for good', async () => {
    const d = deps({
      lookup: vi.fn(async () => ({ status: 'revoked' as const, branch_id: 'b', auth_user_id: 'user-9' })),
    });
    const r = await handleAuth({ agent_id: ID, credential: CRED }, d);
    expect(r).toEqual({ status: 403, body: { error: REVOKED, code: 'revoked' } });
    expect(d.calls.signIn).not.toHaveBeenCalled();
    expect(d.calls.banLogin).toHaveBeenCalledWith('user-9');
  });

  it('still answers "revoked" if locking the login fails', async () => {
    const d = deps({
      lookup: vi.fn(async () => ({ status: 'revoked' as const, branch_id: 'b', auth_user_id: 'u' })),
      banLogin: vi.fn(async () => {
        throw new Error('x');
      }),
    });
    expect((await handleAuth({ agent_id: ID, credential: CRED }, d)).status).toBe(403);
  });
});
