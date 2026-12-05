/** Row shapes of the core schema as the web app uses them. Keep in step with supabase/migrations. */
export type Uuid = string;

export type Branch = {
  id: Uuid;
  name: string;
  code: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  geofence_radius_m: number | null;
  timezone: string;
  letterhead_config: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  created_by: Uuid | null;
  deleted_at: string | null;
};

export type Staff = {
  id: Uuid;
  user_id: Uuid;
  full_name: string;
  email: string;
  phone: string | null;
  employee_code: string | null;
  active: boolean;
  must_change_password: boolean;
  created_at: string;
  created_by: Uuid | null;
  deleted_at: string | null;
};

export type Role = {
  id: Uuid;
  key: string;
  display_name: string;
  description: string | null;
  scope: 'global' | 'branch';
  is_system: boolean;
  sort_order: number;
  deleted_at: string | null;
};

export type Permission = {
  id: Uuid;
  key: string;
  module: string;
  description: string | null;
  is_sensitive: boolean;
};

export type RolePermission = { id: Uuid; role_id: Uuid; permission_id: Uuid; deleted_at: string | null };

export type Assignment = {
  id: Uuid;
  staff_id: Uuid;
  branch_id: Uuid;
  role_id: Uuid;
  designation: string | null;
  active_from: string;
  active_to: string | null;
  deleted_at: string | null;
};

export type UserGrant = {
  id: Uuid;
  staff_id: Uuid;
  permission_id: Uuid;
  branch_id: Uuid | null;
  granted_by: Uuid | null;
  expires_at: string | null;
  reason: string | null;
  created_at: string;
  deleted_at: string | null;
};

export type ModuleRow = {
  id: Uuid;
  key: string;
  name: string;
  description: string | null;
  default_enabled: boolean;
  sort_order: number;
};
export type BranchModule = {
  id: Uuid;
  branch_id: Uuid;
  module_id: Uuid;
  enabled: boolean;
  deleted_at: string | null;
};

export type AuditRow = {
  id: Uuid;
  created_at: string;
  actor_staff_id: Uuid | null;
  branch_id: Uuid | null;
  table_schema: string;
  table_name: string;
  row_id: Uuid | null;
  action: 'insert' | 'update' | 'delete' | 'soft_delete' | 'restore' | 'view';
  old_values: Record<string, unknown> | null;
  new_values: Record<string, unknown> | null;
  reason: string | null;
};

export type NotificationRow = {
  id: Uuid;
  staff_id: Uuid;
  title: string;
  body: string | null;
  link: string | null;
  channel: string;
  read_at: string | null;
  created_at: string;
};

export type SettingRow = {
  id: Uuid;
  key: string;
  value: unknown;
  value_type: 'number' | 'text' | 'boolean' | 'list' | 'json';
  group_name: string;
  description: string | null;
  branch_id: Uuid | null;
};

export type StorageUsageRow = {
  branch_id: Uuid;
  module: string;
  kind: string;
  storage_tier: string;
  file_count: number;
  bytes: number;
};

export type StorageSummary = {
  used_bytes: number;
  limit_bytes: number;
  pct: number;
  level: 'ok' | 'warning' | 'critical';
  warn_pct: number;
  critical_pct: number;
};

/** Result of core.my_access(): who the caller is and what the UI may show. The database still enforces everything. */
export type MyAccess = {
  staff: { id: Uuid; full_name: string; email: string; must_change_password: boolean };
  is_it_admin: boolean;
  is_chairman: boolean;
  is_global: boolean;
  roles: { branch_id: Uuid; role_key: string; display_name: string }[];
  branches: { id: Uuid; name: string; code: string; timezone: string }[];
  permissions: Record<Uuid, string[]>;
};
