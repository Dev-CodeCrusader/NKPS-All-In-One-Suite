import { describe, expect, it } from 'vitest';
import { corsHeaders, generateTempPassword, validateInput } from './logic.ts';

const B1 = '11111111-1111-4111-8111-111111111111';
const B2 = '22222222-2222-4222-8222-222222222222';
const good = {
  email: ' Teacher@NKPS.in ',
  full_name: '  ସୁମିତ୍ରା ପଟ୍ଟନାୟକ ',
  phone: '+91 98614 22834',
  assignments: [
    { branch_id: B1, role_key: 'teacher', designation: 'Maths' },
    { branch_id: B2, role_key: 'teacher' },
  ],
};

describe('validateInput', () => {
  it('accepts a teacher for both branches and tidies the input', () => {
    const r = validateInput(good);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.email).toBe('teacher@nkps.in');
      expect(r.value.full_name).toBe('ସୁମିତ୍ରା ପଟ୍ଟନାୟକ');
      expect(r.value.assignments).toHaveLength(2);
    }
  });
  it.each([
    ['not an object', 'hello'],
    ['bad email', { ...good, email: 'nope' }],
    ['empty name', { ...good, full_name: '   ' }],
    ['bad phone', { ...good, phone: 'call me' }],
    ['no assignments', { ...good, assignments: [] }],
    [
      'too many assignments',
      { ...good, assignments: Array.from({ length: 11 }, (_, i) => ({ branch_id: B1, role_key: `r${i}x` })) },
    ],
    ['bad branch id', { ...good, assignments: [{ branch_id: 'abc', role_key: 'teacher' }] }],
    ['bad role key', { ...good, assignments: [{ branch_id: B1, role_key: 'Teacher!' }] }],
    [
      'duplicate branch+role',
      {
        ...good,
        assignments: [
          { branch_id: B1, role_key: 'teacher' },
          { branch_id: B1, role_key: 'teacher' },
        ],
      },
    ],
    ['bad date', { ...good, assignments: [{ branch_id: B1, role_key: 'teacher', active_from: '1 April' }] }],
    [
      'end before start',
      {
        ...good,
        assignments: [
          { branch_id: B1, role_key: 'teacher', active_from: '2026-05-01', active_to: '2026-04-01' },
        ],
      },
    ],
  ])('rejects: %s', (_name, input) => {
    expect(validateInput(input).ok).toBe(false);
  });
  it('gives plain, short error messages', () => {
    const r = validateInput({ ...good, email: 'x' });
    expect(r.ok === false && r.error).toBe('Enter a valid email address.');
  });
});

describe('generateTempPassword', () => {
  it('is long, mixed and free of look-alike characters', () => {
    for (let i = 0; i < 200; i += 1) {
      const p = generateTempPassword();
      expect(p).toHaveLength(14);
      expect(p).toMatch(/[A-Z]/);
      expect(p).toMatch(/[a-z]/);
      expect(p).toMatch(/[0-9]/);
      expect(p).toMatch(/[!@#$%&*?]/);
      expect(p).not.toMatch(/[0OIl1]/);
    }
  });
  it('never repeats', () => {
    const set = new Set(Array.from({ length: 500 }, () => generateTempPassword()));
    expect(set.size).toBe(500);
  });
  it('refuses weak lengths', () => {
    expect(() => generateTempPassword(6)).toThrow();
  });
});

describe('corsHeaders', () => {
  const allowed = ['https://suite.nkps.in', 'http://localhost:5173'];
  it('echoes an allowed origin', () => {
    expect(corsHeaders('http://localhost:5173', allowed)['Access-Control-Allow-Origin']).toBe(
      'http://localhost:5173',
    );
  });
  it('never echoes an unknown origin', () => {
    expect(corsHeaders('https://evil.example', allowed)['Access-Control-Allow-Origin']).toBe(
      'https://suite.nkps.in',
    );
  });
});
