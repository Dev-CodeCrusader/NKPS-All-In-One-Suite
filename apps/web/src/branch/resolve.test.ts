import { describe, expect, it } from 'vitest';
import { ALL_BRANCHES, resolveActiveBranch } from './resolve';

const b = [{ id: 'b1' }, { id: 'b2' }];
describe('resolveActiveBranch', () => {
  it('starts IT Admin and Chairman on "All branches"', () =>
    expect(resolveActiveBranch(null, b, true)).toBe(ALL_BRANCHES));
  it('starts a single-branch teacher on their branch', () =>
    expect(resolveActiveBranch(null, [{ id: 'b1' }], false)).toBe('b1'));
  it('remembers a still-valid choice', () => expect(resolveActiveBranch('b2', b, false)).toBe('b2'));
  it('drops a remembered branch the person no longer belongs to', () =>
    expect(resolveActiveBranch('b9', b, false)).toBe('b1'));
  it('never gives "All branches" to someone who may not see them', () =>
    expect(resolveActiveBranch(ALL_BRANCHES, b, false)).toBe('b1'));
  it('copes with nobody having any branch', () =>
    expect(resolveActiveBranch('b1', [], false)).toBe(ALL_BRANCHES));
});
