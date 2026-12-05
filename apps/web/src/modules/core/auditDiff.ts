const HIDDEN = new Set(['updated_at']);

/** The columns that changed between two row versions, for a short readable summary in the audit log. */
export function changedKeys(
  oldValues: Record<string, unknown> | null,
  newValues: Record<string, unknown> | null,
): string[] {
  const keys = new Set([...Object.keys(oldValues ?? {}), ...Object.keys(newValues ?? {})]);
  return [...keys]
    .filter((k) => !HIDDEN.has(k) && JSON.stringify(oldValues?.[k]) !== JSON.stringify(newValues?.[k]))
    .sort();
}

const ACTION_LABEL: Record<string, string> = {
  insert: 'Added',
  update: 'Changed',
  soft_delete: 'Removed',
  restore: 'Restored',
  delete: 'Deleted',
  view: 'Viewed',
};
export const actionLabel = (action: string) => ACTION_LABEL[action] ?? action;
