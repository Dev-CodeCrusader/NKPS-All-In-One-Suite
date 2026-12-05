import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { can as canShared, type MyAccess } from '@nkps/shared';
import { useAuth } from '../auth/AuthProvider';
import { core } from '../lib/supabase';

type AccessState = {
  access: MyAccess | null;
  isLoading: boolean;
  error: unknown;
  refetch: () => void;
  /** UI-only check. The database enforces every rule regardless. */
  can: (key: string, branchId?: string | null) => boolean;
};
const AccessContext = createContext<AccessState>({
  access: null,
  isLoading: true,
  error: null,
  refetch: () => {},
  can: () => false,
});

export function AccessProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const query = useQuery({
    queryKey: ['access', session?.user.id],
    enabled: !!session,
    queryFn: async () => {
      const { data, error } = await core().rpc('my_access');
      if (error) throw error;
      return (data ?? null) as MyAccess | null;
    },
  });
  const access = query.data ?? null;
  const can = useCallback(
    (key: string, branchId: string | null = null) => canShared(access, key, branchId),
    [access],
  );
  const { isLoading, error, refetch } = query;
  const value = useMemo<AccessState>(
    () => ({ access, isLoading: !!session && isLoading, error, refetch: () => void refetch(), can }),
    [access, session, isLoading, error, refetch, can],
  );
  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>;
}

export const useAccess = () => useContext(AccessContext);
