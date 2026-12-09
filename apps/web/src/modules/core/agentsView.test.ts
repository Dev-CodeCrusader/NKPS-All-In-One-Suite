import { describe, expect, it } from 'vitest';
import type { AgentJob } from '@nkps/shared';
import {
  canCancelJob,
  jobSummary,
  jobTypeLabel,
  minutesLeft,
  pingOutcome,
  secondsBetween,
} from './agentsView';

const job = (over: Partial<AgentJob> = {}): AgentJob => ({
  id: 'j1',
  branch_id: 'b',
  type: 'ping',
  payload: {},
  status: 'queued',
  target_agent_id: null,
  agent_id: null,
  attempts: 0,
  max_attempts: 3,
  timeout_seconds: 30,
  run_after: '2026-12-09T10:00:00Z',
  cancel_requested: false,
  result: null,
  error: null,
  claimed_at: null,
  started_at: null,
  finished_at: null,
  created_at: '2026-12-09T10:00:00.000Z',
  ...over,
});

describe('agents screen helpers', () => {
  it('counts whole minutes left on a pairing code, never below zero', () => {
    const now = new Date('2026-12-09T10:00:00Z').getTime();
    expect(minutesLeft('2026-12-09T10:15:00Z', now)).toBe(15);
    expect(minutesLeft('2026-12-09T10:00:30Z', now)).toBe(1);
    expect(minutesLeft('2026-12-09T09:59:00Z', now)).toBe(0);
    expect(minutesLeft(null, now)).toBe(0);
  });
  it('times a reply to one decimal', () => {
    expect(secondsBetween('2026-12-09T10:00:00.000Z', '2026-12-09T10:00:01.234Z')).toBe('1.2 s');
    expect(secondsBetween('2026-12-09T10:00:05Z', '2026-12-09T10:00:00Z')).toBe('0.0 s');
  });
  it('summarises each kind of job in a plain line', () => {
    expect(jobSummary(job({ status: 'done', finished_at: '2026-12-09T10:00:00.800Z' }))).toBe(
      'Replied in 0.8 s',
    );
    expect(jobSummary(job({ type: 'print.pdf', status: 'done', finished_at: '2026-12-09T10:00:01Z' }))).toBe(
      'Finished',
    );
    expect(jobSummary(job({ status: 'failed', error: 'Printer is offline' }))).toBe('Printer is offline');
    expect(jobSummary(job({ status: 'cancelled' }))).toBe('Cancelled');
    expect(jobSummary(job({ status: 'running', cancel_requested: true }))).toBe('Stopping…');
    expect(jobSummary(job({ status: 'queued', attempts: 1 }))).toBe('Will try again (try 2 of 3)');
    expect(jobSummary(job())).toBe('');
  });
  it('lets IT Admin cancel only jobs that are not finished', () => {
    for (const s of ['queued', 'claimed', 'running'] as const) expect(canCancelJob({ status: s })).toBe(true);
    for (const s of ['done', 'failed', 'cancelled'] as const) expect(canCancelJob({ status: s })).toBe(false);
  });
  it('tells IT Admin what a ping showed', () => {
    const done = job({
      status: 'done',
      finished_at: '2026-12-09T10:00:01.200Z',
      result: { agent_version: '1.0.0' },
    });
    expect(pingOutcome(done, 'Front office')).toEqual({
      tone: 'success',
      text: 'Front office replied in 1.2 s, version 1.0.0.',
    });
    expect(pingOutcome(job({ status: 'failed', error: 'boom' }), 'Front office').tone).toBe('error');
    expect(pingOutcome(job({ status: 'cancelled' }), 'Front office').tone).toBe('warning');
    const silent = pingOutcome(job({ status: 'queued' }), 'Front office');
    expect(silent.tone).toBe('warning');
    expect(silent.text).toContain('No reply');
    expect(pingOutcome(null, 'X').tone).toBe('warning');
  });
  it('uses a friendly name for known job types and the raw type for the rest', () => {
    expect(jobTypeLabel('ping')).toBe('Test ping');
    expect(jobTypeLabel('print.pdf')).toBe('print.pdf');
  });
});
