import { FunctionsHttpError } from '@supabase/supabase-js';
import type {
  AgentJob,
  AgentOverview,
  Assignment,
  AuditRow,
  Branch,
  BranchModule,
  ModuleRow,
  NewAgent,
  Permission,
  Role,
  RolePermission,
  SettingRow,
  Staff,
  StorageSummary,
  StorageUsageRow,
  UserGrant,
} from '@nkps/shared';
import { NotAllowedError, UserFacingError } from '../../lib/errors';
import { core, supabase } from '../../lib/supabase';

async function must<T>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T> {
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as T;
}
const live = <T extends { is: (c: string, v: null) => T }>(q: T) => q.is('deleted_at', null);

export const listBranches = () => must<Branch[]>(live(core().from('branches').select('*')).order('name'));
export const listRoles = () => must<Role[]>(live(core().from('roles').select('*')).order('sort_order'));
export const listPermissions = () =>
  must<Permission[]>(core().from('permissions').select('*').is('deleted_at', null).order('key'));
export const listRolePermissions = () =>
  must<RolePermission[]>(live(core().from('role_permissions').select('*')));
export const listModules = () =>
  must<ModuleRow[]>(live(core().from('modules').select('*')).order('sort_order'));
export const listBranchModules = () => must<BranchModule[]>(live(core().from('branch_modules').select('*')));
export const listSettings = () =>
  must<SettingRow[]>(live(core().from('settings').select('*')).is('branch_id', null).order('key'));

export type StaffWithAssignments = Staff & { staff_branch_assignments: Assignment[] };
export const listStaff = () =>
  must<StaffWithAssignments[]>(
    live(
      core()
        .from('staff')
        .select(
          '*, staff_branch_assignments(id, staff_id, branch_id, role_id, designation, active_from, active_to, deleted_at)',
        ),
    )
      .is('staff_branch_assignments.deleted_at', null)
      .order('full_name'),
  );

export const listGrants = (staffId: string) =>
  must<UserGrant[]>(
    live(core().from('user_permissions').select('*').eq('staff_id', staffId)).order('created_at', {
      ascending: false,
    }),
  );

export async function getStorageSummary(): Promise<StorageSummary> {
  const { data, error } = await core().rpc('storage_summary');
  if (error) throw error;
  return data as StorageSummary;
}
export const getStorageUsage = () => must<StorageUsageRow[]>(core().from('storage_usage').select('*'));

export type AuditFilters = {
  table?: string;
  action?: string;
  actor?: string;
  branch?: string;
  from?: string;
  to?: string;
};
export const AUDIT_PAGE_SIZE = 25;
export async function listAudit(
  filters: AuditFilters,
  page: number,
): Promise<{ rows: AuditRow[]; total: number }> {
  let q = core().from('audit_log').select('*', { count: 'exact' }).order('created_at', { ascending: false });
  if (filters.table) q = q.eq('table_name', filters.table);
  if (filters.action) q = q.eq('action', filters.action);
  if (filters.actor) q = q.eq('actor_staff_id', filters.actor);
  if (filters.branch) q = q.eq('branch_id', filters.branch);
  if (filters.from) q = q.gte('created_at', new Date(`${filters.from}T00:00:00`).toISOString());
  if (filters.to) q = q.lte('created_at', new Date(`${filters.to}T23:59:59.999`).toISOString());
  const { data, error, count } = await q.range(
    page * AUDIT_PAGE_SIZE,
    page * AUDIT_PAGE_SIZE + AUDIT_PAGE_SIZE - 1,
  );
  if (error) throw error;
  return { rows: (data ?? []) as AuditRow[], total: count ?? 0 };
}

async function run(query: PromiseLike<{ error: unknown }>): Promise<void> {
  const { error } = await query;
  if (error) throw error;
}

/**
 * PostgREST answers an UPDATE that Row Level Security filtered out with success and zero rows, which would show
 * “Saved” for a change that never happened. Asking for the changed ids lets us report that honestly.
 */
async function runUpdate(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<void> {
  const { data, error } = await query;
  if (error) throw error;
  if (Array.isArray(data) && data.length === 0) throw new NotAllowedError();
}

// ---- writes (every one is checked again by Row Level Security) -------------------------------------------------
export type BranchInput = Pick<
  Branch,
  'name' | 'code' | 'address' | 'latitude' | 'longitude' | 'geofence_radius_m' | 'timezone'
>;
export const saveBranch = (id: string | null, input: BranchInput) =>
  id
    ? runUpdate(core().from('branches').update(input).eq('id', id).select('id'))
    : run(core().from('branches').insert(input));

export const updateStaff = (
  id: string,
  patch: Partial<Pick<Staff, 'full_name' | 'phone' | 'employee_code' | 'active'>>,
) => runUpdate(core().from('staff').update(patch).eq('id', id).select('id'));
export const addAssignment = (a: {
  staff_id: string;
  branch_id: string;
  role_id: string;
  designation: string | null;
}) => run(core().from('staff_branch_assignments').insert(a));
export const endAssignment = (id: string, activeTo: string | null) =>
  runUpdate(
    core().from('staff_branch_assignments').update({ active_to: activeTo }).eq('id', id).select('id'),
  );
export const removeAssignment = (id: string) =>
  runUpdate(
    core()
      .from('staff_branch_assignments')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', id)
      .select('id'),
  );

export type CreateStaffInput = {
  email: string;
  full_name: string;
  phone?: string;
  employee_code?: string;
  assignments: { branch_id: string; role_key: string; designation?: string }[];
};
export async function createStaff(
  input: CreateStaffInput,
): Promise<{ staff_id: string; user_id: string; temp_password: string }> {
  const { data, error } = await supabase.functions.invoke('admin-create-user', { body: input });
  if (error) {
    let message: string | undefined;
    if (error instanceof FunctionsHttpError) {
      try {
        message = ((await error.context.json()) as { error?: string }).error;
      } catch {
        /* no body */
      }
    }
    throw new UserFacingError(message ?? 'Could not create the staff member. Try again.');
  }
  return data as { staff_id: string; user_id: string; temp_password: string };
}

export const setRolePermission = (roleId: string, permissionId: string, on: boolean, existingId?: string) =>
  on
    ? run(core().from('role_permissions').insert({ role_id: roleId, permission_id: permissionId }))
    : runUpdate(
        core()
          .from('role_permissions')
          .update({ deleted_at: new Date().toISOString() })
          .eq('id', existingId ?? '')
          .select('id'),
      );

export const addGrant = (g: {
  staff_id: string;
  permission_id: string;
  branch_id: string | null;
  expires_at: string | null;
  reason: string;
}) => run(core().from('user_permissions').insert(g));
export const revokeGrant = (id: string) =>
  runUpdate(
    core()
      .from('user_permissions')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', id)
      .select('id'),
  );

export const setBranchModule = (id: string, enabled: boolean) =>
  runUpdate(core().from('branch_modules').update({ enabled }).eq('id', id).select('id'));
export const saveSetting = (id: string, value: unknown) =>
  runUpdate(core().from('settings').update({ value }).eq('id', id).select('id'));

export async function sendTestNotification(): Promise<void> {
  const { error } = await core().rpc('send_test_notification');
  if (error) throw error;
}

// ---- Local Agents (M1) ------------------------------------------------------------------------------------------
export const listAgents = () =>
  must<AgentOverview[]>(core().from('agent_overview').select('*').order('name'));

export const listAgentJobs = (agentId: string, limit = 15) =>
  must<AgentJob[]>(
    core()
      .from('agent_jobs')
      .select('*')
      .or(`agent_id.eq.${agentId},target_agent_id.eq.${agentId}`)
      .order('created_at', { ascending: false })
      .limit(limit),
  );

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await core().rpc(name, args);
  if (error) throw error;
  return data as T;
}

/** The pairing code in the answer is shown once and is never stored in clear. */
export const createAgent = (branchId: string, name: string) =>
  rpc<NewAgent>('create_agent', { p_branch_id: branchId, p_name: name });
export const newPairingCode = (agentId: string) => rpc<NewAgent>('new_pairing_code', { p_agent_id: agentId });
export const revokeAgent = (agentId: string) => rpc<null>('revoke_agent', { p_agent_id: agentId });
export const sendPing = (agentId: string) => rpc<string>('send_agent_ping', { p_agent_id: agentId });
export const cancelAgentJob = (jobId: string) => rpc<string>('cancel_agent_job', { p_job_id: jobId });

export async function getAgentJob(jobId: string): Promise<AgentJob | null> {
  const { data, error } = await core().from('agent_jobs').select('*').eq('id', jobId).maybeSingle();
  if (error) throw error;
  return (data as AgentJob | null) ?? null;
}
