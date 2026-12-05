export const ALL_BRANCHES = 'all';

/**
 * Which branch is active? Use the remembered choice if it is still allowed; otherwise "all" for people who may
 * see every branch (IT Admin, Chairman), otherwise the first branch they belong to.
 */
export function resolveActiveBranch(
  stored: string | null,
  branches: { id: string }[],
  canAll: boolean,
): string {
  if (stored === ALL_BRANCHES && canAll) return ALL_BRANCHES;
  if (stored && branches.some((b) => b.id === stored)) return stored;
  if (canAll) return ALL_BRANCHES;
  return branches[0]?.id ?? ALL_BRANCHES;
}
