import { describe, expect, it } from 'vitest';
import { UserFacingError, friendlyError } from './errors';

describe('friendlyError', () => {
  it('explains permission problems plainly', () => {
    expect(
      friendlyError({ code: '42501', message: 'new row violates row-level security policy for table "x"' }),
    ).toBe('You’re not allowed to do that.');
    expect(friendlyError({ message: 'permission denied for table audit_log' })).toBe(
      'You’re not allowed to do that.',
    );
  });
  it('explains duplicates and in-use rows', () => {
    expect(friendlyError({ code: '23505' })).toBe('That already exists.');
    expect(friendlyError({ code: '23503' })).toBe('That is still being used somewhere else.');
  });
  it('passes through our own database messages', () => {
    expect(friendlyError({ code: '54000', message: 'The file is too large. The limit is 5.0 MB.' })).toBe(
      'The file is too large. The limit is 5.0 MB.',
    );
  });
  it('never leaks technical text', () => {
    expect(
      friendlyError({ code: 'XX000', message: 'relation "core.x" does not exist at character 14' }),
    ).toBe('Something went wrong. Please try again.');
    expect(friendlyError(undefined)).toBe('Something went wrong. Please try again.');
  });
  it('recognises a dropped connection', () => {
    expect(friendlyError(new TypeError('Failed to fetch'))).toContain('Can’t reach the server');
  });
  it('shows messages from UserFacingError as they are', () => {
    expect(friendlyError(new UserFacingError('Choose a branch first.'))).toBe('Choose a branch first.');
  });
});
