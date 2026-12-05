// Runs the web app's REAL data code through supabase-js against REAL PostgREST + PostgreSQL (JWT checked, RLS on).
// Run with scripts/db/integration.sh
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { MyAccess } from '@nkps/shared';
import { jwtFor, mintJwt, startGateway, USERS, type UserName } from '../../../../scripts/integration/harness';

const state = vi.hoisted(() => ({ client: null as unknown as SupabaseClient }));
// api.ts imports { core, supabase } from lib/supabase. Point both at whoever is "signed in" in this test.
vi.mock('../lib/supabase', () => ({
  core: () => state.client.schema('core'),
  supabase: new Proxy({}, { get: (_t, k) => (state.client as never)[k] }),
}));

import * as api from '../modules/core/api';
import { friendlyError } from '../lib/errors';

let gateway: Awaited<ReturnType<typeof startGateway>>;
const as = (user: UserName | { token: string }) => {
  const token = typeof user === 'string' ? jwtFor(user) : user.token;
  state.client = createClient(gateway.url, 'anon-placeholder', {
    accessToken: async () => token,
    auth: { persistSession: false, autoRefreshToken: false },
  });
};
const core = () => state.client.schema('core');
const access = async () => (await core().rpc('my_access')).data as MyAccess;

beforeAll(async () => {
  gateway = await startGateway();
});
afterAll(async () => {
  await gateway.close();
});

describe('sign-in gate: my_access', () => {
  it('IT Admin: global, both branches, labelled "IT Admin"', async () => {
    as('admin');
    const a = await access();
    expect(a.is_it_admin).toBe(true);
    expect(a.branches).toHaveLength(2);
    expect(a.roles[0]?.display_name).toBe('IT Admin');
    expect(a.staff.must_change_password).toBe(true); // bootstrap forces a password change
    expect(Object.values(a.permissions)[0]).toContain('core.audit.view');
  });
  it('a two-branch teacher gets both branches, with permissions in each', async () => {
    as('both');
    const a = await access();
    expect(a.branches.map((b) => b.code).sort()).toEqual(['B1', 'B2']);
    expect(a.is_global).toBe(false);
    for (const b of a.branches) expect(a.permissions[b.id]).toContain('exams.result.enter');
    expect(a.staff.full_name).toBe('ସୁମିତ୍ରା Both Branches');
  });
  it('a one-branch teacher gets one branch and no admin permissions', async () => {
    as('teacherA');
    const a = await access();
    expect(a.branches).toHaveLength(1);
    expect(Object.values(a.permissions).flat()).not.toContain('core.audit.view');
  });
  it('a token for someone with no staff record gets nothing', async () => {
    as({ token: mintJwt('99999999-9999-4999-8999-999999999999') });
    expect((await core().rpc('my_access')).data).toBeNull();
    expect(await api.listBranches()).toHaveLength(0);
  });
  it('an expired or forged token is refused by the API itself', async () => {
    as({ token: mintJwt(USERS.admin, { expiresInSeconds: -60 }) });
    await expect(api.listBranches()).rejects.toBeTruthy();
    as({ token: mintJwt(USERS.admin, { secret: 'a-completely-different-secret-value-xxxxxxxx' }) });
    await expect(api.listBranches()).rejects.toBeTruthy();
  });
});

describe('branch isolation through the real API', () => {
  it('lists only permitted branches', async () => {
    as('teacherA');
    expect(await api.listBranches()).toHaveLength(1);
    as('both');
    expect(await api.listBranches()).toHaveLength(2);
    as('admin');
    expect(await api.listBranches()).toHaveLength(2);
  });
  it('a teacher sees only their own staff row; IT Admin sees everyone with assignments embedded', async () => {
    as('teacherA');
    expect(await api.listStaff()).toHaveLength(1);
    as('admin');
    const staff = await api.listStaff();
    expect(staff.length).toBeGreaterThanOrEqual(5);
    const both = staff.find((s) => s.email === 'both@test.nkps')!;
    expect(both.staff_branch_assignments).toHaveLength(2); // embedded select + soft-delete filter work
    expect(both.full_name).toContain('ସୁମିତ୍ରା'); // Odia survives the whole round trip
  });
  it('module toggles are limited to the person’s branches (same query as the menu)', async () => {
    const q = () =>
      core().from('branch_modules').select('branch_id, enabled, modules(key)').is('deleted_at', null);
    as('teacherA');
    const a = (await q()).data!;
    as('admin');
    const all = (await q()).data!;
    expect(all.length).toBe(14);
    expect(a.length).toBe(7);
    expect((a[0] as unknown as { modules: { key: string } }).modules.key).toBeTruthy(); // many-to-one embed arrives as an object
  });
});

describe('writes are refused honestly', () => {
  it('IT Admin can save a branch; a teacher gets "not allowed", not a fake success', async () => {
    as('admin');
    const branches = await api.listBranches();
    const b1 = branches.find((b) => b.code === 'B1')!;
    await api.saveBranch(b1.id, {
      name: b1.name,
      code: b1.code,
      address: 'Test road',
      latitude: 20.2961,
      longitude: 85.8245,
      geofence_radius_m: 150,
      timezone: 'Asia/Kolkata',
    });
    expect((await api.listBranches()).find((b) => b.id === b1.id)).toMatchObject({
      address: 'Test road',
      geofence_radius_m: 150,
    });

    as('teacherA');
    const err = await api.saveBranch(b1.id, { ...b1, name: 'Hacked' }).catch((e) => e);
    expect(err.code).toBe('42501');
    expect(friendlyError(err)).toBe('You’re not allowed to do that.');
    as('admin');
    expect((await api.listBranches()).find((b) => b.id === b1.id)?.name).not.toBe('Hacked');
  });
  it('a teacher cannot create a branch or change settings', async () => {
    as('teacherA');
    const created = await api
      .saveBranch(null, {
        name: 'Evil',
        code: 'EV',
        address: null,
        latitude: null,
        longitude: null,
        geofence_radius_m: null,
        timezone: 'Asia/Kolkata',
      })
      .catch((e) => e);
    expect(friendlyError(created)).toBe('You’re not allowed to do that.');
    const setting = (await core().from('settings').select('id').eq('key', 'files.max_size_bytes').single())
      .data!;
    expect(await api.saveSetting(setting.id, 999999999).catch((e) => e.code)).toBe('42501');
  });
  it('IT Admin can edit a setting and read it back as a number', async () => {
    as('admin');
    const s = (await api.listSettings()).find((x) => x.key === 'files.max_size_bytes')!;
    await api.saveSetting(s.id, 6291456);
    expect((await api.listSettings()).find((x) => x.key === 'files.max_size_bytes')?.value).toBe(6291456);
    await api.saveSetting(s.id, 5242880);
  });
  it('role matrix: IT Admin toggles a permission off and on; a teacher cannot', async () => {
    as('admin');
    const [roles, perms, links] = await Promise.all([
      api.listRoles(),
      api.listPermissions(),
      api.listRolePermissions(),
    ]);
    const driver = roles.find((r) => r.key === 'driver')!;
    const perm = perms.find((p) => p.key === 'print.job.create')!;
    expect(links.some((l) => l.role_id === driver.id && l.permission_id === perm.id)).toBe(false);
    await api.setRolePermission(driver.id, perm.id, true);
    const on = (await api.listRolePermissions()).find(
      (l) => l.role_id === driver.id && l.permission_id === perm.id,
    )!;
    await api.setRolePermission(driver.id, perm.id, false, on.id);
    expect(
      (await api.listRolePermissions()).some((l) => l.role_id === driver.id && l.permission_id === perm.id),
    ).toBe(false);
    await api.setRolePermission(driver.id, perm.id, true); // a fresh row after a soft delete
    await api.setRolePermission(
      driver.id,
      perm.id,
      false,
      (await api.listRolePermissions()).find((l) => l.role_id === driver.id && l.permission_id === perm.id)!
        .id,
    );
    as('teacherA');
    expect(await api.setRolePermission(driver.id, perm.id, true).catch((e) => e.code)).toBe('42501');
  });
  it('per-user grants: IT Admin gives and removes one; the granter is recorded; a teacher cannot self-grant', async () => {
    as('admin');
    const staff = await api.listStaff();
    const a = staff.find((s) => s.email === 'teacher.a@test.nkps')!;
    const perm = (await api.listPermissions()).find((p) => p.key === 'core.audit.view')!;
    const b1 = (await api.listBranches()).find((b) => b.code === 'B1')!;
    await api.addGrant({
      staff_id: a.id,
      permission_id: perm.id,
      branch_id: b1.id,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      reason: 'integration test',
    });
    const grants = await api.listGrants(a.id);
    expect(grants).toHaveLength(1);
    expect(grants[0]?.granted_by).toBe((await access()).staff.id);

    as('teacherA');
    expect((await access()).permissions[b1.id]).toContain('core.audit.view'); // takes effect without re-login
    expect((await api.listAudit({}, 0)).total).toBeGreaterThan(0); // and opens the audit log for that branch
    expect(
      await api
        .addGrant({ staff_id: a.id, permission_id: perm.id, branch_id: null, expires_at: null, reason: 'x' })
        .catch((e) => e.code),
    ).toBe('42501');

    as('admin');
    await api.revokeGrant(grants[0]!.id);
    as('teacherA');
    expect((await api.listAudit({}, 0)).total).toBe(0);
  });
});

describe('audit log viewer', () => {
  it('IT Admin sees records with exact counts, filters and paging; a teacher sees none', async () => {
    as('admin');
    const all = await api.listAudit({}, 0);
    expect(all.total).toBeGreaterThan(25);
    expect(all.rows).toHaveLength(api.AUDIT_PAGE_SIZE);
    const page2 = await api.listAudit({}, 1);
    expect(page2.rows[0]?.id).not.toBe(all.rows[0]?.id);
    const branchesOnly = await api.listAudit({ table: 'branches', action: 'update' }, 0);
    expect(branchesOnly.rows.length).toBeGreaterThan(0);
    expect(branchesOnly.rows.every((r) => r.table_name === 'branches' && r.action === 'update')).toBe(true);
    const created = await api.listAudit({ table: 'branches', action: 'insert' }, 0);
    expect(created.rows.every((r) => r.created_at)).toBe(true);
    as('teacherB');
    expect((await api.listAudit({}, 0)).total).toBe(0);
  });
  it('shows who made a change', async () => {
    as('admin');
    const me = (await access()).staff.id;
    const { rows } = await api.listAudit({ table: 'branches', action: 'update', actor: me }, 0);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]?.actor_staff_id).toBe(me);
  });
});

describe('notifications (what the bell does)', () => {
  it('IT Admin’s test notification arrives, can be marked read, but its text cannot be edited', async () => {
    as('admin');
    await api.sendTestNotification();
    const list = () =>
      core()
        .from('notifications')
        .select('*')
        .eq('channel', 'in_app')
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(20);
    const rows = (await list()).data!;
    expect(rows[0]).toMatchObject({ title: 'Test notification', read_at: null });
    expect(
      (
        await core()
          .from('notifications')
          .update({ read_at: new Date().toISOString() })
          .in('id', [rows[0]!.id])
          .select('id')
      ).data,
    ).toHaveLength(1);
    const edit = await core().from('notifications').update({ title: 'Hacked' }).eq('id', rows[0]!.id);
    expect(edit.error?.code).toBe('42501');
    as('teacherA');
    expect((await list()).data).toHaveLength(0); // nobody else sees it
  });
  it('a teacher cannot send one', async () => {
    as('teacherA');
    expect(await api.sendTestNotification().catch((e) => e.code)).toBe('42501');
  });
});

describe('storage numbers', () => {
  it('IT Admin gets the summary; a teacher is refused', async () => {
    as('admin');
    const s = await api.getStorageSummary();
    expect(s).toMatchObject({
      used_bytes: 0,
      limit_bytes: 10737418240,
      level: 'ok',
      warn_pct: 70,
      critical_pct: 85,
    });
    expect(await api.getStorageUsage()).toEqual([]);
    as('teacherA');
    expect(await api.getStorageSummary().catch((e) => e.code)).toBe('42501');
  });
  it('upload limits come back as numbers the uploader can use', async () => {
    as('teacherA');
    const { data } = await core()
      .from('settings')
      .select('key, value, branch_id')
      .like('key', 'files.%')
      .is('deleted_at', null);
    const byKey = Object.fromEntries(data!.map((r) => [r.key, r.value]));
    expect(byKey['files.max_size_bytes']).toBe(5242880);
    expect(byKey['files.photo_max_px']).toBe(512);
    expect(byKey['files.thumb_px']).toBe(96);
    expect(byKey['files.photo_quality']).toBe(0.8);
  });
});

describe('file records through the real API', () => {
  const args = (over: Record<string, unknown> = {}) => ({
    p_bucket: 'nkps-private',
    p_kind: 'photo',
    p_mime: 'image/webp',
    p_name: 'a.webp',
    p_size_bytes: 4000,
    p_original_size_bytes: 4_000_000,
    p_sha256: 'a'.repeat(64),
    p_module: 'core',
    p_retention_rule: null,
    p_thumb_of: null,
    ...over,
  });
  it('registers, refuses another branch, enforces size, and reports in plain words', async () => {
    as('admin');
    const [b1, b2] = ['B1', 'B2'].map((c) =>
      api.listBranches().then((bs) => bs.find((b) => b.code === c)!.id),
    );
    const [id1, id2] = [await b1, await b2];
    as('teacherA');
    const ok = await core().rpc('register_file', args({ p_branch_id: id1 }));
    expect(ok.error).toBeNull();
    expect(ok.data).toMatchObject({ duplicate: false, bucket: 'nkps-private' });
    const other = await core().rpc('register_file', args({ p_branch_id: id2, p_sha256: 'b'.repeat(64) }));
    expect(friendlyError(other.error)).toBe('You’re not allowed to do that.');
    const big = await core().rpc(
      'register_file',
      args({ p_branch_id: id1, p_size_bytes: 6 * 1024 * 1024, p_sha256: 'c'.repeat(64) }),
    );
    expect(friendlyError(big.error)).toBe('The file is too large. The limit is 5.0 MB.');
    const sensitive = await core().rpc(
      'register_file',
      args({ p_branch_id: id1, p_bucket: 'nkps-sensitive', p_sha256: 'd'.repeat(64) }),
    );
    expect(sensitive.error?.code).toBe('42501');
  });
});
