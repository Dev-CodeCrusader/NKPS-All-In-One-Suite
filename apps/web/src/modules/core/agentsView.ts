// Small pure helpers for the Local agents screen (kept apart from the page so they are easy to test).
import { isFinalJobStatus, type AgentJob, type AgentJobStatus, type AgentState } from '@nkps/shared';

export const STATE_TONE: Record<AgentState, 'green' | 'amber' | 'blue' | 'red'> = {
  online: 'green',
  offline: 'amber',
  waiting: 'blue',
  revoked: 'red',
};

export const JOB_STATUS_LABEL: Record<AgentJobStatus, string> = {
  queued: 'Waiting',
  claimed: 'Picked up',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
};
export const JOB_STATUS_TONE: Record<AgentJobStatus, 'slate' | 'green' | 'amber' | 'red' | 'blue'> = {
  queued: 'slate',
  claimed: 'blue',
  running: 'blue',
  done: 'green',
  failed: 'red',
  cancelled: 'amber',
};

export const JOB_TYPE_LABEL: Record<string, string> = { ping: 'Test ping' };
export const jobTypeLabel = (type: string) => JOB_TYPE_LABEL[type] ?? type;

/** Whole minutes (rounded up) until a pairing code stops working; 0 once it has. */
export function minutesLeft(expiresIso: string | null, now = Date.now()): number {
  if (!expiresIso) return 0;
  return Math.max(0, Math.ceil((new Date(expiresIso).getTime() - now) / 60_000));
}

/** Seconds from sending a job to its reply, one decimal ("1.2 s"). */
export function secondsBetween(fromIso: string, toIso: string): string {
  return `${Math.max(0, (new Date(toIso).getTime() - new Date(fromIso).getTime()) / 1000).toFixed(1)} s`;
}

/** One plain line about what happened to a job. */
export function jobSummary(j: AgentJob): string {
  if (j.status === 'done') {
    if (j.type === 'ping' && j.finished_at)
      return `Replied in ${secondsBetween(j.created_at, j.finished_at)}`;
    return 'Finished';
  }
  if (j.status === 'failed') return j.error ?? 'Failed';
  if (j.status === 'cancelled') return j.error ?? 'Cancelled';
  if (j.cancel_requested) return 'Stopping…';
  if (j.status === 'queued' && j.attempts > 0)
    return `Will try again (try ${j.attempts + 1} of ${j.max_attempts})`;
  return '';
}

export const canCancelJob = (j: Pick<AgentJob, 'status'>) => !isFinalJobStatus(j.status);

export type PingOutcome = { tone: 'success' | 'warning' | 'error'; text: string };

/** What to tell IT Admin after a ping: the reply, or why there is none yet. */
export function pingOutcome(job: AgentJob | null, agentName: string): PingOutcome {
  if (job?.status === 'done' && job.finished_at) {
    const v = typeof job.result?.agent_version === 'string' ? `, version ${job.result.agent_version}` : '';
    return {
      tone: 'success',
      text: `${agentName} replied in ${secondsBetween(job.created_at, job.finished_at)}${v}.`,
    };
  }
  if (job?.status === 'failed')
    return { tone: 'error', text: `${agentName} could not answer: ${job.error ?? 'unknown reason'}` };
  if (job?.status === 'cancelled')
    return { tone: 'warning', text: `The ping to ${agentName} was cancelled.` };
  return {
    tone: 'warning',
    text: `No reply from ${agentName} yet. It may be switched off or without internet. The ping is dropped after 30 seconds.`,
  };
}
