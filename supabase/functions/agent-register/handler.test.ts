import { describe, expect, it, vi } from 'vitest';
import { generateCredential } from '../_shared/agent-logic.ts';
import { handleRegister, INVALID_CODE, type RegisterDeps } from './handler.ts';

const AGENT = {
  agent_id: '11111111-1111-4111-8111-111111111111',
  branch_id: '22222222-2222-4222-8222-222222222222',
  name: 'Front office',
};

function deps(
  over: Partial<RegisterDeps> = {},
): RegisterDeps & { calls: Record<string, ReturnType<typeof vi.fn>> } {
  const calls = {
    redeem: vi.fn(async () => AGENT),
    createLogin: vi.fn(async () => ({ userId: 'user-1' })),
    complete: vi.fn(async () => true),
    deleteLogin: vi.fn(async () => undefined),
  };
  return { ...calls, ...over, calls } as never;
}

describe('agent-register', () => {
  it.each([
    ['text', 'hello'],
    ['no code', {}],
    ['short code', { pairing_code: 'ABC' }],
    ['look-alike letters', { pairing_code: 'ABCDE-FGHO1' }],
    ['number', { pairing_code: 12345 }],
  ])('refuses %s without touching the database', async (_n, body) => {
    const d = deps();
    const r = await handleRegister(body, d);
    expect(r.status).toBe(400);
    expect(d.calls.redeem).not.toHaveBeenCalled();
  });

  it('answers a wrong, used or expired code the same way and creates nothing', async () => {
    const d = deps({ redeem: vi.fn(async () => null) });
    const r = await handleRegister({ pairing_code: 'ABCDE-FGH23' }, d);
    expect(r).toEqual({ status: 401, body: { error: INVALID_CODE } });
    expect(d.calls.createLogin).not.toHaveBeenCalled();
  });

  it('pairs: login for the agent, activation, and the credential returned once', async () => {
    const d = deps();
    const r = await handleRegister(
      {
        pairing_code: 'abcde fgh23',
        hostname: '  FRONT-PC\u0000 ',
        version: '1.0.0',
        capabilities: ['ping', 'Bad Type', 42, 'print.pdf'],
      },
      d,
    );
    expect(r.status).toBe(201);
    expect(r.body.agent_id).toBe(AGENT.agent_id);
    expect(r.body.branch_id).toBe(AGENT.branch_id);
    expect(String(r.body.credential)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(d.calls.redeem).toHaveBeenCalledWith('abcde fgh23');
    const login = d.calls.createLogin.mock.calls[0]![0] as { email: string; password: string };
    expect(login.email).toBe(`agent-${AGENT.agent_id}@agents.nkps.in`);
    expect(login.password).toBe(r.body.credential);
    expect(d.calls.complete).toHaveBeenCalledWith({
      agentId: AGENT.agent_id,
      userId: 'user-1',
      hostname: 'FRONT-PC',
      version: '1.0.0',
      capabilities: ['ping', 'print.pdf'],
    });
  });

  it('stops if the login cannot be created, and tells IT Admin to issue a new code', async () => {
    const d = deps({ createLogin: vi.fn(async () => null) });
    const r = await handleRegister({ pairing_code: 'ABCDE-FGH23' }, d);
    expect(r.status).toBe(500);
    expect(String(r.body.error)).toContain('new code');
    expect(r.body.credential).toBeUndefined();
    expect(d.calls.complete).not.toHaveBeenCalled();
  });

  it('removes the login again if the agent cannot be activated', async () => {
    const d = deps({ complete: vi.fn(async () => false) });
    const r = await handleRegister({ pairing_code: 'ABCDE-FGH23' }, d);
    expect(r.status).toBe(500);
    expect(r.body.credential).toBeUndefined();
    expect(d.calls.deleteLogin).toHaveBeenCalledWith('user-1');
  });
});

describe('generateCredential', () => {
  it('is 256 random bits as 43 URL-safe characters, different every time', () => {
    const seen = new Set(Array.from({ length: 50 }, () => generateCredential()));
    expect(seen.size).toBe(50);
    for (const c of seen) expect(c).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
  it('refuses a short random source', () => {
    expect(() => generateCredential(() => new Uint8Array(8))).toThrow();
  });
  it('encodes bytes exactly (known answer)', () => {
    expect(generateCredential(() => new Uint8Array(32))).toBe('A'.repeat(43));
    expect(generateCredential(() => new Uint8Array(32).fill(255))).toBe('_'.repeat(42) + '8');
  });
});
