import { describe, expect, it } from 'vitest';
import { assertUniqueKeys, buildMenu, type ModuleDef } from './registry';
import { modules } from './index';

const mod = (key: string, items: ModuleDef['menu'], alwaysOn = false): ModuleDef => ({
  key,
  name: key,
  alwaysOn,
  routes: [],
  menu: items,
  permissions: [],
});
const core = mod(
  'core',
  [
    { label: 'Home', to: '/' },
    { label: 'Staff', to: '/admin/staff', permission: 'core.staff.view' },
  ],
  true,
);
const exams = mod('exams', [
  { label: 'Results', to: '/exams/results', permission: 'exams.result.view' },
  { label: 'Papers', to: '/exams/papers', permission: 'exams.paper.upload' },
]);
const print = mod('print', [{ label: 'Queue', to: '/print', permission: 'print.job.create' }]);

describe('buildMenu', () => {
  it('shows only enabled modules and permitted items', () => {
    const menu = buildMenu([core, exams, print], {
      enabledKeys: new Set(['exams']),
      can: (p) => ['exams.result.view'].includes(p),
    });
    expect(menu.map((s) => s.module.key)).toEqual(['core', 'exams']);
    expect(menu[0]!.items.map((i) => i.label)).toEqual(['Home']); // Staff hidden: no permission
    expect(menu[1]!.items.map((i) => i.label)).toEqual(['Results']); // Papers hidden: no permission
  });
  it('always keeps core, whatever is switched on', () => {
    expect(buildMenu([core], { enabledKeys: new Set(), can: () => false }).map((s) => s.module.key)).toEqual([
      'core',
    ]);
  });
  it('hides a module the branch has switched off, even for a fully permitted person', () => {
    const menu = buildMenu([core, exams], { enabledKeys: new Set(), can: () => true });
    expect(menu.map((s) => s.module.key)).toEqual(['core']);
  });
  it('leaves out a module with nothing visible', () => {
    expect(buildMenu([print], { enabledKeys: new Set(['print']), can: () => false })).toEqual([]);
  });
  it('lets a brand-new module plug in with no change to the others', () => {
    const fees = mod('fees', [{ label: 'Fees', to: '/fees' }]);
    const menu = buildMenu([core, exams, fees], { enabledKeys: new Set(['fees']), can: () => true });
    expect(menu.map((s) => s.module.key)).toEqual(['core', 'fees']);
  });
});

describe('module discovery', () => {
  it('finds the core module automatically and puts it first', () => {
    expect(modules[0]?.key).toBe('core');
    expect(modules[0]?.alwaysOn).toBe(true);
  });
  it('rejects two modules with the same key', () => {
    expect(() => assertUniqueKeys([core, mod('core', [])])).toThrow('Two modules use the key "core"');
  });
  it('declares routes and menu entries that point at each other', () => {
    for (const m of modules) {
      const paths = new Set(m.routes.map((r) => (r.index ? '/' : `/${r.path}`)));
      for (const item of m.menu)
        expect(paths.has(item.to), `${m.key}: menu ${item.to} has no route`).toBe(true);
    }
  });
});
