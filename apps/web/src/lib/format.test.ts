import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime, zonedInputToIso } from './format';

describe('formatDateTime', () => {
  it('shows India time by default, whatever the device’s zone', () => {
    expect(formatDateTime('2026-12-05T04:30:00Z')).toBe('05 Dec 2026, 10:00 am');
    expect(formatDateTime('2026-12-05T18:29:00Z')).toBe('05 Dec 2026, 11:59 pm');
    expect(formatDateTime('2026-12-05T18:31:00Z')).toBe('06 Dec 2026, 12:01 am'); // crosses midnight in India, not in UTC
  });
  it('uses the branch time zone when one is given', () => {
    expect(formatDateTime('2026-12-05T04:30:00Z', 'UTC')).toBe('05 Dec 2026, 4:30 am');
    expect(formatDate('2026-12-05T20:00:00Z', 'Asia/Kolkata')).toBe('06 Dec 2026');
  });
});

describe('zonedInputToIso', () => {
  it('reads typed times as India time', () => {
    expect(zonedInputToIso('2026-12-05T10:00')).toBe('2026-12-05T04:30:00.000Z');
    expect(zonedInputToIso('2026-12-05T00:15', 'Asia/Kolkata')).toBe('2026-12-04T18:45:00.000Z');
  });
  it('round-trips with the display', () => {
    const iso = zonedInputToIso('2027-03-01T09:05');
    expect(formatDateTime(iso)).toBe('01 Mar 2027, 9:05 am');
  });
  it('handles daylight saving elsewhere (so a branch abroad would also work)', () => {
    expect(zonedInputToIso('2026-07-01T12:00', 'America/New_York')).toBe('2026-07-01T16:00:00.000Z');
    expect(zonedInputToIso('2026-01-01T12:00', 'America/New_York')).toBe('2026-01-01T17:00:00.000Z');
  });
  it('rejects nonsense', () => {
    expect(() => zonedInputToIso('soon')).toThrow();
  });
});
