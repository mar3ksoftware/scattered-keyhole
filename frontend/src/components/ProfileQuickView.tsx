import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useChat } from '../context/ChatContext';
import { ReportDialog } from './ReportDialog';

type ProfileQuickViewProps = {
  readonly username: string | null;
  readonly onClose: () => void;
};

export function ProfileQuickView({ username, onClose }: ProfileQuickViewProps) {
  const { users, profiles, getSafetyNumber, blocked, blockUser, unblockUser } = useChat();
  const [reporting, setReporting] = useState(false);
  // getSafetyNumber is async — resolve into state instead of rendering the
  // promise directly (React treats a rendered thenable as an async client
  // component and throws).
  const [safetyNumber, setSafetyNumber] = useState<string | null>(null);
  useEffect(() => {
    if (username === null) {
      setSafetyNumber(null);
      return;
    }
    let cancelled = false;
    void getSafetyNumber(username).then((number) => {
      if (!cancelled) setSafetyNumber(number);
    });
    return () => {
      cancelled = true;
    };
  }, [username, getSafetyNumber]);
  if (username === null) return null;

  const profile = profiles[username];
  const online = users.some((u) => u.username === username);
  const isBlocked = blocked.includes(username);

  return createPortal(
    <>
      <div
        role="button"
        tabIndex={0}
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
        onClick={onClose}
        onKeyDown={(e) => {
          if (e.key === 'Escape' || e.key === 'Enter') onClose();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Profile of ${username}`}
          onClick={(e) => e.stopPropagation()}
          className="glass w-full max-w-sm rounded-2xl p-6 border border-zinc-300/50 dark:border-zinc-700/50"
        >
          <div className="mb-4 flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-indigo-500/20 text-lg font-semibold text-indigo-300">
              {username.slice(0, 1).toUpperCase()}
            </div>
            <div className="min-w-0">
              <p className="truncate text-base font-semibold text-zinc-900 dark:text-zinc-100">
                {profile?.displayName ?? username}
              </p>
              <p className="truncate text-xs text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">
                {username}
              </p>
            </div>
            <span
              className={`ml-auto h-2.5 w-2.5 shrink-0 rounded-full ${
                online ? 'bg-emerald-500' : 'bg-zinc-500'
              }`}
              aria-label={online ? 'Online' : 'Offline'}
            />
          </div>
          {profile?.status !== undefined && profile.status.length > 0 && (
            <p className="mb-3 text-sm text-zinc-700 dark:text-zinc-300">{profile.status}</p>
          )}
          {safetyNumber !== null && (
            <div className="rounded-lg border border-zinc-200/60 dark:border-zinc-800/60 bg-zinc-50/40 dark:bg-zinc-900/40 p-3">
              <p className="mb-1 text-xs font-semibold text-zinc-500 dark:text-zinc-500 dark:text-zinc-500 uppercase tracking-wider">
                Safety number
              </p>
              <p className="break-all font-mono text-xs text-zinc-700 dark:text-zinc-300">
                {safetyNumber}
              </p>
            </div>
          )}
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            {/* Item 12.4: device-local block + hashed report. */}
            <button
              type="button"
              onClick={() => (isBlocked ? unblockUser(username) : blockUser(username))}
              className="rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/50 dark:bg-zinc-800/50 px-3 py-2 text-sm text-zinc-700 dark:text-zinc-300 transition-colors hover:bg-zinc-200/50 dark:bg-zinc-700/50"
            >
              {isBlocked ? 'Unblock' : 'Block'}
            </button>
            <button
              type="button"
              onClick={() => setReporting(true)}
              className="rounded-lg border border-rose-400/40 px-3 py-2 text-sm text-rose-400 transition-colors hover:bg-rose-500/10"
            >
              Report
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/50 dark:bg-zinc-800/50 px-4 py-2 text-sm text-zinc-800 dark:text-zinc-200 transition-colors hover:bg-zinc-200/50 dark:bg-zinc-700/50"
            >
              Close
            </button>
          </div>
        </div>
      </div>
      {reporting && (
        <ReportDialog kind="user" target={username} onClose={() => setReporting(false)} />
      )}
    </>,
    document.body,
  );
}
