import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { NotificationRow } from '@nkps/shared';
import { useAccess } from '../access/AccessProvider';
import { friendlyError } from '../lib/errors';
import { formatDate } from '../lib/format';
import { core, supabase } from '../lib/supabase';

export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 45) return 'just now';
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  return formatDate(iso);
}

export function NotificationList({
  items,
  onOpen,
  isLoading = false,
  error = null,
  onRetry,
}: {
  items: NotificationRow[];
  onOpen: (n: NotificationRow) => void;
  isLoading?: boolean;
  error?: unknown;
  onRetry?: () => void;
}) {
  if (isLoading)
    return (
      <p role="status" className="p-4 text-sm text-slate-500">
        Loading…
      </p>
    );
  if (error) {
    return (
      <div role="alert" className="space-y-2 p-4 text-sm">
        <p className="text-red-800">{friendlyError(error)}</p>
        {onRetry && (
          <button type="button" className="font-semibold text-brand-700 hover:underline" onClick={onRetry}>
            Try again
          </button>
        )}
      </div>
    );
  }
  if (items.length === 0) return <p className="p-4 text-sm text-slate-500">No notifications yet.</p>;
  return (
    <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
      {items.map((n) => (
        <li key={n.id}>
          <button
            type="button"
            onClick={() => onOpen(n)}
            className="block w-full px-4 py-3 text-left hover:bg-slate-50"
          >
            <span className="flex items-start gap-2">
              {!n.read_at && (
                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand-600" aria-label="Unread" />
              )}
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-slate-900">{n.title}</span>
                {n.body && <span className="block text-sm text-slate-600">{n.body}</span>}
                <span className="block text-xs text-slate-400">{timeAgo(n.created_at)}</span>
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function NotificationBell() {
  const { access } = useAccess();
  const staffId = access?.staff.id;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  const {
    data = [],
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['notifications', staffId],
    enabled: !!staffId,
    queryFn: async () => {
      const { data, error } = await core()
        .from('notifications')
        .select('*')
        .eq('channel', 'in_app')
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(20);
      if (error) throw error;
      return (data ?? []) as NotificationRow[];
    },
  });

  // Live updates: a new row for this person refreshes the bell straight away.
  useEffect(() => {
    if (!staffId) return;
    const channel = supabase
      .channel(`notifications-${staffId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'core', table: 'notifications', filter: `staff_id=eq.${staffId}` },
        () => {
          void queryClient.invalidateQueries({ queryKey: ['notifications', staffId] });
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [staffId, queryClient]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const unread = data.filter((n) => !n.read_at).length;

  async function markRead(ids: string[]) {
    if (ids.length === 0) return;
    await core().from('notifications').update({ read_at: new Date().toISOString() }).in('id', ids);
    await queryClient.invalidateQueries({ queryKey: ['notifications', staffId] });
  }

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
          void refetch(); // opening the bell always asks again, so it is right even if live updates dropped
        }}
        className="relative -m-1 rounded-md p-2.5 text-white hover:bg-white/10"
      >
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {unread > 0 && (
          <span className="absolute right-0 top-0 min-w-[1.25rem] rounded-full bg-amber-400 px-1 text-center text-xs font-semibold text-slate-900">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 z-40 mt-2 w-[min(22rem,calc(100vw-1.5rem))] overflow-hidden rounded-lg border border-slate-200 bg-white text-slate-900 shadow-xl">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2">
            <span className="text-sm font-semibold">Notifications</span>
            {unread > 0 && (
              <button
                type="button"
                className="text-sm font-semibold text-brand-700 hover:underline"
                onClick={() => void markRead(data.filter((n) => !n.read_at).map((n) => n.id))}
              >
                Mark all read
              </button>
            )}
          </div>
          <NotificationList
            items={data}
            isLoading={isLoading}
            error={error}
            onRetry={() => void refetch()}
            onOpen={(n) => {
              void markRead(n.read_at ? [] : [n.id]);
              setOpen(false);
              if (n.link) navigate(n.link);
            }}
          />
        </div>
      )}
    </div>
  );
}
