// agent-register: an agent exchanges a one-time pairing code for its own login and long-lived credential.
// No Deno APIs here; index.ts supplies the real dependencies, the tests supply fakes.
import {
  agentLoginEmail,
  cleanCapabilities,
  cleanText,
  generateCredential,
  isValidPairingCode,
  reply,
  type Reply,
} from '../_shared/agent-logic.ts';

export type RegisterDeps = {
  /** Database: marks the code used and returns the agent, or null for a wrong, used or expired code. */
  redeem(code: string): Promise<{ agent_id: string; branch_id: string; name: string } | null>;
  /** Auth: creates the agent's own login. */
  createLogin(input: {
    email: string;
    password: string;
    agentId: string;
    branchId: string;
  }): Promise<{ userId: string } | null>;
  /** Database: activates the agent. False if it could not be activated. */
  complete(input: {
    agentId: string;
    userId: string;
    hostname?: string;
    version?: string;
    capabilities: string[];
  }): Promise<boolean>;
  deleteLogin(userId: string): Promise<void>;
  credential?: () => string;
};

export const INVALID_CODE = 'This pairing code is not valid or has expired. Ask IT Admin for a new one.';

export async function handleRegister(body: unknown, deps: RegisterDeps): Promise<Reply> {
  if (typeof body !== 'object' || body === null)
    return reply(400, { error: 'Send the pairing details as JSON.' });
  const b = body as Record<string, unknown>;
  if (!isValidPairingCode(b.pairing_code))
    return reply(400, { error: 'The pairing code should look like ABCDE-FGH23.' });

  const agent = await deps.redeem(b.pairing_code);
  if (!agent) return reply(401, { error: INVALID_CODE });

  const credential = (deps.credential ?? generateCredential)();
  const login = await deps.createLogin({
    email: agentLoginEmail(agent.agent_id),
    password: credential,
    agentId: agent.agent_id,
    branchId: agent.branch_id,
  });
  // The code is already used up, so a failure from here on needs a fresh code from IT Admin.
  if (!login) return reply(500, { error: 'Pairing could not be finished. Ask IT Admin for a new code.' });

  const ok = await deps.complete({
    agentId: agent.agent_id,
    userId: login.userId,
    hostname: cleanText(b.hostname, 120),
    version: cleanText(b.version, 40),
    capabilities: cleanCapabilities(b.capabilities),
  });
  if (!ok) {
    await deps.deleteLogin(login.userId); // never leave a working login behind for an agent that is not active
    return reply(500, { error: 'Pairing could not be finished. Ask IT Admin for a new code.' });
  }
  return reply(201, { agent_id: agent.agent_id, branch_id: agent.branch_id, name: agent.name, credential });
}
