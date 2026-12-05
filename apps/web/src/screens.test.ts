import { describe, expect, it } from 'vitest';
import { MIN_PASSWORD_LENGTH, passwordProblem } from './auth/ChangePasswordPage';
import { toBranchInput } from './modules/core/pages/BranchesPage';
import { parseSettingInput } from './modules/core/pages/SettingsPage';
import { actionLabel, changedKeys } from './modules/core/auditDiff';
import { timeAgo } from './shell/NotificationBell';

describe('password rules', () => {
  it('requires length, letters and numbers, and a matching confirmation', () => {
    expect(passwordProblem('short1', 'short1')).toContain(String(MIN_PASSWORD_LENGTH));
    expect(passwordProblem('onlyletterslong', 'onlyletterslong')).toBe('Use both letters and numbers.');
    expect(passwordProblem('1234567890123', '1234567890123')).toBe('Use both letters and numbers.');
    expect(passwordProblem('GoodPass12345', 'GoodPass12346')).toBe('The two passwords are not the same.');
    expect(passwordProblem('GoodPass12345', 'GoodPass12345')).toBeNull();
  });
});

describe('branch form', () => {
  const ok = {
    name: 'N K Public School',
    code: 'B1',
    address: '',
    timezone: 'Asia/Kolkata',
    latitude: '',
    longitude: '',
    radius: '',
  };
  it('accepts a branch with no location yet', () =>
    expect(toBranchInput(ok)).toMatchObject({
      name: 'N K Public School',
      latitude: null,
      geofence_radius_m: null,
    }));
  it('accepts coordinates and a radius', () => {
    expect(toBranchInput({ ...ok, latitude: '20.2961', longitude: '85.8245', radius: '150' })).toMatchObject({
      latitude: 20.2961,
      longitude: 85.8245,
      geofence_radius_m: 150,
    });
  });
  it.each([
    ['empty name', { name: ' ' }],
    ['bad code', { code: 'B 1!' }],
    ['latitude out of range', { latitude: '95', longitude: '10' }],
    ['only latitude', { latitude: '20' }],
    ['radius too small', { radius: '5' }],
    ['radius not whole', { radius: '10.5' }],
  ])('rejects %s with a plain message', (_n, patch) =>
    expect(typeof toBranchInput({ ...ok, ...patch })).toBe('string'),
  );
});

describe('settings input', () => {
  it('parses each kind of setting', () => {
    expect(parseSettingInput('number', '5242880')).toEqual({ value: 5242880 });
    expect(parseSettingInput('number', 'abc')).toEqual({ error: 'Enter a number.' });
    expect(parseSettingInput('boolean', 'true')).toEqual({ value: true });
    expect(parseSettingInput('list', '[70, 85]')).toEqual({ value: [70, 85] });
    expect(parseSettingInput('list', '{"a":1}')).toHaveProperty('error');
    expect(parseSettingInput('json', '{oops')).toHaveProperty('error');
    expect(parseSettingInput('text', ' keep spaces ')).toEqual({ value: ' keep spaces ' });
  });
});

describe('audit helpers', () => {
  it('lists only the columns that really changed', () => {
    expect(
      changedKeys({ name: 'A', code: 'B1', updated_at: '1' }, { name: 'B', code: 'B1', updated_at: '2' }),
    ).toEqual(['name']);
    expect(changedKeys({ deleted_at: null }, { deleted_at: '2026-01-01' })).toEqual(['deleted_at']);
    expect(changedKeys(null, null)).toEqual([]);
  });
  it('speaks plainly', () => {
    expect(actionLabel('soft_delete')).toBe('Removed');
    expect(actionLabel('view')).toBe('Viewed');
  });
});

describe('timeAgo', () => {
  const now = new Date('2026-12-05T10:00:00Z').getTime();
  it('is short and readable', () => {
    expect(timeAgo('2026-12-05T09:59:50Z', now)).toBe('just now');
    expect(timeAgo('2026-12-05T09:30:00Z', now)).toBe('30 min ago');
    expect(timeAgo('2026-12-05T07:00:00Z', now)).toBe('3 h ago');
  });
});
