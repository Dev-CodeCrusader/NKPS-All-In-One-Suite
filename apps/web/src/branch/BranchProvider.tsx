import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useAccess } from '../access/AccessProvider';
import { setActiveBranchGetter } from '../lib/files';
import { ALL_BRANCHES, resolveActiveBranch } from './resolve';

const KEY = 'nkps.activeBranch';
type Branch = { id: string; name: string; code: string; timezone: string };
type BranchState = {
  branches: Branch[];
  /** The selected branch id, or null for "All branches". */
  activeBranchId: string | null;
  canSeeAll: boolean;
  setActiveBranch: (id: string) => void;
};
const BranchContext = createContext<BranchState>({
  branches: [],
  activeBranchId: null,
  canSeeAll: false,
  setActiveBranch: () => {},
});

function readStored(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  } // a UI preference only; never used for access
}

export function BranchProvider({ children }: { children: ReactNode }) {
  const { access } = useAccess();
  const branches = useMemo(() => access?.branches ?? [], [access]);
  const canSeeAll = !!access?.is_global && branches.length > 1;
  const [stored, setStored] = useState<string | null>(readStored);
  const resolved = resolveActiveBranch(stored, branches, canSeeAll);
  const activeBranchId = resolved === ALL_BRANCHES ? null : resolved;

  useEffect(() => {
    setActiveBranchGetter(() => activeBranchId);
  }, [activeBranchId]);

  const setActiveBranch = useCallback((id: string) => {
    setStored(id);
    try {
      localStorage.setItem(KEY, id);
    } catch {
      /* storage may be blocked; the choice just won't be remembered */
    }
  }, []);

  const value = useMemo(
    () => ({ branches, activeBranchId, canSeeAll, setActiveBranch }),
    [branches, activeBranchId, canSeeAll, setActiveBranch],
  );
  return <BranchContext.Provider value={value}>{children}</BranchContext.Provider>;
}

export const useBranch = () => useContext(BranchContext);
