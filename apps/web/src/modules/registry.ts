import type { RouteObject } from 'react-router-dom';

export type MenuItem = {
  label: string;
  /** Absolute path, e.g. "/admin/branches". */
  to: string;
  /** Hidden unless the person has this permission (in the active branch). */
  permission?: string;
  /** Optional sub-heading inside the module's section of the menu. */
  group?: string;
};

/**
 * Every module is one folder under src/modules/<key>/ whose index.ts default-exports a ModuleDef.
 * Folders are discovered automatically, so adding a module never means editing another module or the shell.
 */
export type ModuleDef = {
  key: string;
  name: string;
  /** Core is always on; every other module follows the per-branch switch in core.branch_modules. */
  alwaysOn?: boolean;
  routes: RouteObject[];
  menu: MenuItem[];
  /** Permission keys this module uses (documentation and the Roles screen). */
  permissions: string[];
};

export type MenuSection = { module: ModuleDef; items: MenuItem[] };

/** Menu = enabled modules x permitted items. A module with nothing visible is left out entirely. */
export function buildMenu(
  modules: ModuleDef[],
  opts: { enabledKeys: ReadonlySet<string>; can: (permission: string) => boolean },
): MenuSection[] {
  return modules
    .filter((m) => m.alwaysOn || opts.enabledKeys.has(m.key))
    .map((module) => ({ module, items: module.menu.filter((i) => !i.permission || opts.can(i.permission)) }))
    .filter((s) => s.items.length > 0);
}

export function assertUniqueKeys(modules: ModuleDef[]): void {
  const seen = new Set<string>();
  for (const m of modules) {
    if (seen.has(m.key)) throw new Error(`Two modules use the key "${m.key}".`);
    seen.add(m.key);
  }
}
