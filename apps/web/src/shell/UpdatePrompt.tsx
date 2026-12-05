import { useRegisterSW } from 'virtual:pwa-register/react';

/** Shown when a new version has been downloaded. The person chooses when to reload, so nothing is lost mid-task. */
export function UpdatePrompt() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW();
  if (!needRefresh) return null;
  return (
    <div
      role="status"
      className="fixed inset-x-3 bottom-3 z-50 mx-auto flex max-w-md items-center justify-between gap-3 rounded-lg bg-slate-900 px-4 py-3 text-sm text-white shadow-xl"
    >
      <span>A new version is available.</span>
      <span className="flex gap-2">
        <button
          type="button"
          className="rounded px-2 py-1 text-slate-300 hover:text-white"
          onClick={() => setNeedRefresh(false)}
        >
          Later
        </button>
        <button
          type="button"
          className="rounded bg-amber-400 px-3 py-1 font-semibold text-slate-900"
          onClick={() => void updateServiceWorker(true)}
        >
          Reload
        </button>
      </span>
    </div>
  );
}
