import { useBranch } from '../branch/BranchProvider';
import { ALL_BRANCHES } from '../branch/resolve';

type Props = {
  branches: { id: string; name: string; code: string }[];
  value: string | null;
  canSeeAll: boolean;
  onChange: (id: string) => void;
};

/** "All branches" appears only for people who may see every branch. */
export function BranchSelect({ branches, value, canSeeAll, onChange }: Props) {
  if (branches.length <= 1 && !canSeeAll) {
    return <span className="truncate text-sm font-semibold text-white/90">{branches[0]?.name ?? ''}</span>;
  }
  return (
    <select
      aria-label="Branch"
      value={value ?? ALL_BRANCHES}
      onChange={(e) => onChange(e.target.value)}
      className="max-w-[10rem] truncate rounded-md border border-white/30 bg-brand-800 px-2 py-2 text-sm font-semibold text-white md:max-w-xs"
    >
      {canSeeAll && <option value={ALL_BRANCHES}>All branches</option>}
      {branches.map((b) => (
        <option key={b.id} value={b.id}>
          {b.name}
        </option>
      ))}
    </select>
  );
}

export function BranchSwitcher() {
  const { branches, activeBranchId, canSeeAll, setActiveBranch } = useBranch();
  return (
    <BranchSelect
      branches={branches}
      value={activeBranchId}
      canSeeAll={canSeeAll}
      onChange={setActiveBranch}
    />
  );
}
