import { Suspense, useState } from 'react';
import { Outlet } from 'react-router-dom';
import { BranchSwitcher } from './BranchSwitcher';
import { NotificationBell } from './NotificationBell';
import { Sidebar } from './Sidebar';
import { UpdatePrompt } from './UpdatePrompt';
import { Spinner } from '../ui';
import { UserMenu } from './UserMenu';

export function Layout() {
  const [drawer, setDrawer] = useState(false);
  return (
    <div className="min-h-screen md:flex">
      {/* Desktop sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white md:block">
        <div className="flex h-14 items-center px-4 text-lg font-semibold text-brand-700">NKPS Suite</div>
        <Sidebar />
      </aside>
      {/* Mobile drawer */}
      {drawer && (
        <div
          className="fixed inset-0 z-40 md:hidden"
          onMouseDown={(e) => e.target === e.currentTarget && setDrawer(false)}
        >
          <div className="absolute inset-0 bg-slate-900/50" aria-hidden />
          <aside className="relative h-full w-72 max-w-[85vw] overflow-y-auto bg-white shadow-xl">
            <div className="flex h-14 items-center justify-between px-4">
              <span className="text-lg font-semibold text-brand-700">NKPS Suite</span>
              <button
                type="button"
                aria-label="Close menu"
                className="-m-2 p-2 text-2xl text-slate-500"
                onClick={() => setDrawer(false)}
              >
                ×
              </button>
            </div>
            <Sidebar onNavigate={() => setDrawer(false)} />
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header
          className="sticky top-0 z-30 flex h-14 items-center gap-2 bg-brand-700 px-3 text-white"
          style={{ paddingTop: 'env(safe-area-inset-top)' }}
        >
          <button
            type="button"
            aria-label="Open menu"
            className="-ml-1 rounded-md p-2.5 hover:bg-white/10 md:hidden"
            onClick={() => setDrawer(true)}
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden
            >
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <span className="font-semibold md:hidden">NKPS</span>
          <div className="ml-auto flex items-center gap-2">
            <BranchSwitcher />
            <NotificationBell />
            <UserMenu />
          </div>
        </header>
        <main className="mx-auto w-full max-w-6xl flex-1 p-3 md:p-6">
          <Suspense fallback={<Spinner />}>
            <Outlet />
          </Suspense>
        </main>
      </div>
      <UpdatePrompt />
    </div>
  );
}
