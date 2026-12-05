import { assertUniqueKeys, type ModuleDef } from './registry';

// Auto-discovery: ./attendance/index.ts, ./exams/index.ts ... each default-exports a ModuleDef.
const found = import.meta.glob<{ default: ModuleDef }>('./*/index.ts', { eager: true });

export const modules: ModuleDef[] = Object.values(found)
  .map((m) => m.default)
  .sort((a, b) => (a.alwaysOn ? -1 : 0) - (b.alwaysOn ? -1 : 0) || a.name.localeCompare(b.name));

assertUniqueKeys(modules);
