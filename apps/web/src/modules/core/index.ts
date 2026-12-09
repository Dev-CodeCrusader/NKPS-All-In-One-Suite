import { createElement, lazy } from 'react';
import type { ModuleDef } from '../registry';
import { DashboardPage } from './pages/DashboardPage';

// Admin screens load on demand, so a teacher who never opens them never downloads them.
const page = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) =>
  createElement(lazy(() => load().then((m) => ({ default: m[name] }))));

/** Core: shell home plus the IT Admin screens. Always on. A template for every module that follows. */
const core: ModuleDef = {
  key: 'core',
  name: 'Core',
  alwaysOn: true,
  routes: [
    { index: true, element: createElement(DashboardPage) },
    { path: 'admin/branches', element: page(() => import('./pages/BranchesPage'), 'BranchesPage') },
    { path: 'admin/staff', element: page(() => import('./pages/StaffPage'), 'StaffPage') },
    { path: 'admin/roles', element: page(() => import('./pages/RolesPage'), 'RolesPage') },
    { path: 'admin/grants', element: page(() => import('./pages/GrantsPage'), 'GrantsPage') },
    { path: 'admin/modules', element: page(() => import('./pages/ModulesPage'), 'ModulesPage') },
    { path: 'admin/settings', element: page(() => import('./pages/SettingsPage'), 'SettingsPage') },
    { path: 'admin/audit', element: page(() => import('./pages/AuditPage'), 'AuditPage') },
    { path: 'admin/storage', element: page(() => import('./pages/StoragePage'), 'StoragePage') },
    { path: 'admin/agents', element: page(() => import('./pages/AgentsPage'), 'AgentsPage') },
  ],
  menu: [
    { label: 'Home', to: '/' },
    { label: 'Branches', to: '/admin/branches', permission: 'core.branches.view', group: 'Administration' },
    { label: 'Staff', to: '/admin/staff', permission: 'core.staff.view', group: 'Administration' },
    {
      label: 'Roles and permissions',
      to: '/admin/roles',
      permission: 'core.roles.manage',
      group: 'Administration',
    },
    {
      label: 'Per-user permissions',
      to: '/admin/grants',
      permission: 'core.permissions.grant',
      group: 'Administration',
    },
    { label: 'Modules', to: '/admin/modules', permission: 'core.modules.manage', group: 'Administration' },
    { label: 'Settings', to: '/admin/settings', permission: 'core.settings.manage', group: 'Administration' },
    { label: 'Audit log', to: '/admin/audit', permission: 'core.audit.view', group: 'Administration' },
    { label: 'Storage', to: '/admin/storage', permission: 'core.storage.view', group: 'Administration' },
    { label: 'Local agents', to: '/admin/agents', permission: 'core.agents.view', group: 'Administration' },
  ],
  permissions: [
    'core.branches.view',
    'core.branches.manage',
    'core.staff.view',
    'core.staff.manage',
    'core.roles.manage',
    'core.permissions.grant',
    'core.modules.manage',
    'core.settings.manage',
    'core.audit.view',
    'core.storage.view',
    'core.files.read',
    'core.files.upload',
    'core.files.manage',
    'core.agents.view',
    'core.agents.manage',
  ],
};

export default core;
