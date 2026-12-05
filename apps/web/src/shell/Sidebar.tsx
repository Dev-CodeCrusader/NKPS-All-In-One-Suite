import { NavLink } from 'react-router-dom';
import { useAccess } from '../access/AccessProvider';
import { useBranch } from '../branch/BranchProvider';
import { modules } from '../modules';
import { buildMenu } from '../modules/registry';
import { useEnabledModules } from '../modules/useEnabledModules';

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { can } = useAccess();
  const { activeBranchId } = useBranch();
  const { enabledKeys } = useEnabledModules();
  const sections = buildMenu(modules, { enabledKeys, can: (p) => can(p, activeBranchId) });
  const link = ({ isActive }: { isActive: boolean }) =>
    `block rounded-md px-3 py-2.5 text-sm font-medium ${isActive ? 'bg-brand-700 text-white' : 'text-slate-700 hover:bg-slate-100'}`;
  return (
    <nav aria-label="Main" className="space-y-5 p-3">
      {sections.map(({ module, items }) => (
        <div key={module.key}>
          {!module.alwaysOn && (
            <p className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">
              {module.name}
            </p>
          )}
          {items.map((item, i) => (
            <div key={item.to}>
              {item.group && item.group !== items[i - 1]?.group && (
                <p className="px-3 pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-slate-400">
                  {item.group}
                </p>
              )}
              <NavLink to={item.to} end={item.to === '/'} className={link} onClick={onNavigate}>
                {item.label}
              </NavLink>
            </div>
          ))}
        </div>
      ))}
    </nav>
  );
}
