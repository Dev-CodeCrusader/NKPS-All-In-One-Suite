import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { primaryRoleLabel } from '@nkps/shared';
import { useAccess } from '../access/AccessProvider';
import { useAuth } from '../auth/AuthProvider';

export function UserMenu() {
  const { access } = useAccess();
  const { signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  if (!access) return null;
  const initial = [...access.staff.full_name.trim()][0]?.toUpperCase() ?? '?'; // spreads by character, so Odia and Hindi names work
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label="Account menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex h-10 w-10 items-center justify-center rounded-full bg-amber-400 font-semibold text-slate-900"
      >
        {initial}
      </button>
      {open && (
        <div className="absolute right-0 z-40 mt-2 w-64 rounded-lg border border-slate-200 bg-white p-2 text-slate-900 shadow-xl">
          <div className="px-3 py-2">
            <p className="truncate font-semibold">{access.staff.full_name}</p>
            <p className="truncate text-sm text-slate-500">{access.staff.email}</p>
            <p className="mt-1 text-sm font-semibold text-brand-700">{primaryRoleLabel(access)}</p>
          </div>
          <Link
            to="/change-password"
            onClick={() => setOpen(false)}
            className="block rounded px-3 py-2.5 text-sm hover:bg-slate-100"
          >
            Change password
          </Link>
          <button
            type="button"
            onClick={() => void signOut()}
            className="block w-full rounded px-3 py-2.5 text-left text-sm hover:bg-slate-100"
          >
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
