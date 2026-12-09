import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PERMISSION_KEYS,
  PERMISSION_KEY_PATTERN,
  ROLE_KEYS,
  MODULE_KEYS,
  roleLabel,
  primaryRoleLabel,
  can,
  fitWithin,
  quotaLevel,
  formatBytes,
  type MyAccess,
} from './index';

const seed = readFileSync(
  resolve(__dirname, '../../../supabase/migrations/0006_seed_reference_data.sql'),
  'utf8',
);

describe('shared stays in step with the SQL seed', () => {
  it('has exactly the permission keys the database seeds', () => {
    // Every migration may add keys with `insert into core.permissions ... on conflict`.
    const dir = resolve(__dirname, '../../../supabase/migrations');
    const sqlKeys: string[] = [];
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort()) {
      const sql = readFileSync(resolve(dir, file), 'utf8');
      for (const block of sql.split('insert into core.permissions').slice(1)) {
        const body = block.slice(0, block.indexOf('on conflict'));
        sqlKeys.push(...[...body.matchAll(/^\s+\('([a-z_.]+)',\s+'[a-z]+',/gm)].map((m) => m[1] as string));
      }
    }
    expect(sqlKeys.length).toBeGreaterThan(50);
    expect(new Set(sqlKeys).size).toBe(sqlKeys.length); // no key seeded twice
    expect([...PERMISSION_KEYS].sort()).toEqual([...sqlKeys].sort());
  });
  it('has exactly the roles and modules the database seeds', () => {
    const roles = [
      ...seed.matchAll(/^\s+\('([a-z_]+)',\s+'[A-Za-z ]+',\s+'[^']*',\s+'(?:global|branch)'/gm),
    ].map((m) => m[1]);
    expect([...ROLE_KEYS].sort()).toEqual([...roles].sort());
    const modBlock = seed.slice(
      seed.indexOf('insert into core.modules'),
      seed.indexOf('insert into core.notification_channels'),
    );
    const mods = [...modBlock.matchAll(/^\s+\('([a-z_]+)',/gm)].map((m) => m[1]);
    expect([...MODULE_KEYS].sort()).toEqual([...mods].sort());
  });
  it('every permission key follows the naming pattern', () => {
    for (const k of PERMISSION_KEYS) expect(k).toMatch(PERMISSION_KEY_PATTERN);
  });
});

describe('role labels', () => {
  it('shows super_admin as IT Admin, always', () => {
    expect(roleLabel('super_admin')).toBe('IT Admin');
    expect(roleLabel('super_admin', 'Super Admin')).toBe('IT Admin');
  });
  it('falls back for custom roles', () => {
    expect(roleLabel('librarian', 'Librarian')).toBe('Librarian');
    expect(roleLabel('librarian')).toBe('librarian');
  });
});

const access = (over: Partial<MyAccess> = {}): MyAccess => ({
  staff: { id: 's1', full_name: 'A', email: 'a@x', must_change_password: false },
  is_it_admin: false,
  is_chairman: false,
  is_global: false,
  roles: [{ branch_id: 'b1', role_key: 'teacher', display_name: 'Teacher' }],
  branches: [{ id: 'b1', name: 'One', code: 'B1', timezone: 'Asia/Kolkata' }],
  permissions: { b1: ['exams.exam.view'], b2: ['exams.result.enter'] },
  ...over,
});

describe('can() and primaryRoleLabel()', () => {
  it('checks per branch and across branches', () => {
    expect(can(access(), 'exams.exam.view', 'b1')).toBe(true);
    expect(can(access(), 'exams.exam.view', 'b2')).toBe(false);
    expect(can(access(), 'exams.result.enter')).toBe(true);
    expect(can(null, 'x')).toBe(false);
  });
  it('picks the strongest role as the label', () => {
    const a = access({
      roles: [
        { branch_id: 'b1', role_key: 'teacher', display_name: 'Teacher' },
        { branch_id: 'b2', role_key: 'super_admin', display_name: 'IT Admin' },
      ],
    });
    expect(primaryRoleLabel(a)).toBe('IT Admin');
  });
});

describe('file helpers', () => {
  it('scales the longest side down and never up', () => {
    expect(fitWithin(4000, 3000, 512)).toEqual({ width: 512, height: 384 });
    expect(fitWithin(3000, 4000, 512)).toEqual({ width: 384, height: 512 });
    expect(fitWithin(300, 200, 512)).toEqual({ width: 300, height: 200 });
    expect(fitWithin(5000, 1, 512)).toEqual({ width: 512, height: 1 });
    expect(() => fitWithin(0, 10, 512)).toThrow();
  });
  it('raises quota alerts at 70% and 85%', () => {
    const GB = 1024 ** 3;
    expect(quotaLevel(6.9 * GB, 10 * GB)).toBe('ok');
    expect(quotaLevel(7 * GB, 10 * GB)).toBe('warning');
    expect(quotaLevel(8.4 * GB, 10 * GB)).toBe('warning');
    expect(quotaLevel(8.5 * GB, 10 * GB)).toBe('critical');
    expect(quotaLevel(1, 0)).toBe('ok');
  });
  it('formats sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(4 * 1024 * 1024)).toBe('4.0 MB');
    expect(formatBytes(10 * 1024 ** 3)).toBe('10.0 GB');
  });
});

import {
  agentState,
  agentLoginEmail,
  formatPairingCode,
  isValidPairingCode,
  isFinalJobStatus,
  normalizePairingCode,
  PAIRING_ALPHABET,
} from './index';

describe('agents', () => {
  it('works out what the portal shows for each agent', () => {
    expect(agentState({ status: 'pending', online: false })).toBe('waiting');
    expect(agentState({ status: 'active', online: true })).toBe('online');
    expect(agentState({ status: 'active', online: false })).toBe('offline');
    expect(agentState({ status: 'active', online: null })).toBe('offline');
    expect(agentState({ status: 'revoked', online: true })).toBe('revoked');
  });
  it('reads pairing codes the way the database does', () => {
    expect(normalizePairingCode(' abcde-fgh23 ')).toBe('ABCDEFGH23');
    expect(formatPairingCode('abcdefgh23')).toBe('ABCDE-FGH23');
    expect(isValidPairingCode('ABCDE-FGH23')).toBe(true);
    expect(isValidPairingCode('abcdefgh23')).toBe(true);
    expect(isValidPairingCode('ABCDE-FGH2')).toBe(false); // too short
    expect(isValidPairingCode('ABCDE-FGH2O')).toBe(false); // O is not in the alphabet
    expect(PAIRING_ALPHABET).toHaveLength(32);
    for (const bad of ['0', 'O', '1', 'I']) expect(PAIRING_ALPHABET).not.toContain(bad);
  });
  it('knows which job states are final', () => {
    expect(['done', 'failed', 'cancelled'].every((s) => isFinalJobStatus(s as never))).toBe(true);
    expect(['queued', 'claimed', 'running'].some((s) => isFinalJobStatus(s as never))).toBe(false);
  });
  it('builds the agent login address from its id', () => {
    expect(agentLoginEmail('abc')).toBe('agent-abc@agents.nkps.in');
  });
});
