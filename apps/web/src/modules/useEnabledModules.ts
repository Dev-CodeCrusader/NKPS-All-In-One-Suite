import { useQuery } from '@tanstack/react-query';
import { useAccess } from '../access/AccessProvider';
import { useBranch } from '../branch/BranchProvider';
import { core } from '../lib/supabase';

type Row = { branch_id: string; enabled: boolean; modules: { key: string } | { key: string }[] | null };

/** Module keys switched on for the active branch (or in any of the person's branches for "All branches"). */
export function useEnabledModules() {
  const { access } = useAccess();
  const { activeBranchId } = useBranch();
  const query = useQuery({
    queryKey: ['enabled-modules', access?.staff.id],
    enabled: !!access,
    queryFn: async () => {
      const { data, error } = await core()
        .from('branch_modules')
        .select('branch_id, enabled, modules(key)')
        .is('deleted_at', null);
      if (error) throw error;
      return (data ?? []) as unknown as Row[];
    },
  });
  const keys = new Set<string>();
  for (const row of query.data ?? []) {
    if (!row.enabled || (activeBranchId && row.branch_id !== activeBranchId)) continue;
    const mod = Array.isArray(row.modules) ? row.modules[0] : row.modules;
    if (mod) keys.add(mod.key);
  }
  return { enabledKeys: keys, isLoading: query.isLoading };
}
