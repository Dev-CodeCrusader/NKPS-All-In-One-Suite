/** Local Agent shapes and small rules shared by the web app, the agent and the Edge Functions. Keep in step with migration 0008. */
import type { Uuid } from './types';

export const AGENT_JOB_STATUSES = ['queued', 'claimed', 'running', 'done', 'failed', 'cancelled'] as const;
export type AgentJobStatus = (typeof AGENT_JOB_STATUSES)[number];

/** A job in one of these states will not change any more. */
export const FINAL_JOB_STATUSES: readonly AgentJobStatus[] = ['done', 'failed', 'cancelled'];
export const isFinalJobStatus = (s: AgentJobStatus) => FINAL_JOB_STATUSES.includes(s);

export const AGENT_STATUSES = ['pending', 'active', 'revoked'] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

/** The job type every agent understands. Later milestones register more (print.pdf, whatsapp.send, ...). */
export const PING_JOB_TYPE = 'ping';
export const JOB_TYPE_PATTERN = /^[a-z][a-z0-9_.]{1,60}$/;

/** One row of core.agent_overview. */
export type AgentOverview = {
  id: Uuid;
  branch_id: Uuid;
  name: string;
  status: AgentStatus;
  paired_at: string | null;
  revoked_at: string | null;
  created_at: string;
  hostname: string | null;
  version: string | null;
  capabilities: string[] | null;
  free_disk_bytes: number | null;
  last_heartbeat_at: string | null;
  online: boolean | null;
  pairing_expires_at: string | null;
};

export type AgentJob = {
  id: Uuid;
  branch_id: Uuid;
  type: string;
  payload: Record<string, unknown>;
  status: AgentJobStatus;
  target_agent_id: Uuid | null;
  agent_id: Uuid | null;
  attempts: number;
  max_attempts: number;
  timeout_seconds: number;
  run_after: string;
  cancel_requested: boolean;
  result: Record<string, unknown> | null;
  error: string | null;
  claimed_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
};

export type NewAgent = { agent_id: Uuid; pairing_code: string; expires_at: string };

/** What the portal shows for an agent. */
export type AgentState = 'waiting' | 'online' | 'offline' | 'revoked';
export function agentState(a: Pick<AgentOverview, 'status' | 'online'>): AgentState {
  if (a.status === 'revoked') return 'revoked';
  if (a.status === 'pending') return 'waiting';
  return a.online ? 'online' : 'offline';
}
export const AGENT_STATE_LABEL: Record<AgentState, string> = {
  waiting: 'Waiting to pair',
  online: 'Online',
  offline: 'Offline',
  revoked: 'Revoked',
};

/** 32 letters and digits without 0, O, 1 and I, so a code read aloud or copied by hand is hard to get wrong. */
export const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PAIRING_CODE_LENGTH = 10;

/** Upper-case, drop spaces and dashes. The database does the same before it compares. */
export function normalizePairingCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '');
}
export function isValidPairingCode(input: string): boolean {
  const c = normalizePairingCode(input);
  return c.length === PAIRING_CODE_LENGTH && [...c].every((ch) => PAIRING_ALPHABET.includes(ch));
}
/** XXXXX-XXXXX */
export function formatPairingCode(input: string): string {
  const c = normalizePairingCode(input);
  return c.length > 5 ? `${c.slice(0, 5)}-${c.slice(5)}` : c;
}

/** The stand-in login the agent-register function creates for every agent. No mail is ever sent to it. */
export const agentLoginEmail = (agentId: Uuid) => `agent-${agentId}@agents.nkps.in`;
