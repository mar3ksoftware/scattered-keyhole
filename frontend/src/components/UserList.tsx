import { type FormEvent, useEffect, useState } from 'react';
import { useChat } from '../context/ChatContext';
import type { UserInfo } from '../types';
import { UserItem } from './UserItem';

type UserListProps = {
  readonly users: readonly UserInfo[];
  readonly selectedUser: string | null;
  readonly onSelectUser: (username: string) => void;
  readonly onViewProfile?: ((username: string) => void) | undefined;
};

/** Users seen within this window render under "Active now". */
export const ACTIVE_WINDOW_MS = 60_000;

/** Age-based re-render so users move between Active now and idle unattended. */
const TICK_MS = 15_000;

export function isActiveUser(user: UserInfo, now: number): boolean {
  return now - (user.lastActiveAt ?? user.joinedAt) < ACTIVE_WINDOW_MS;
}

export function UserList({ users, selectedUser, onSelectUser, onViewProfile }: UserListProps) {
  const { user, messages, directory } = useChat();
  const [, setTick] = useState(0);
  const [draft, setDraft] = useState('');
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    const id = setInterval(() => setTick((value) => value + 1), TICK_MS);
    return () => clearInterval(id);
  }, []);

  const otherUsers =
    user === null ? users : users.filter((candidate) => candidate.username !== user.username);

  // Conversation partners with message history who are not online. Offline
  // DMs stay reachable here so flushed messages can actually be opened —
  // and a chat with someone who left can be continued.
  const onlineNames = new Set(otherUsers.map((candidate) => candidate.username));
  const lastMessageAt = new Map<string, number>();
  for (const message of messages) {
    const peer = message.isOwn ? message.toUsername : message.fromUsername;
    if (peer === user?.username) continue;
    lastMessageAt.set(peer, Math.max(lastMessageAt.get(peer) ?? 0, message.timestamp));
  }
  const offlinePeers = [...lastMessageAt.entries()]
    .filter(([peer]) => !onlineNames.has(peer))
    .sort((a, b) => b[1] - a[1])
    .map(([peer]) => peer);

  const now = Date.now();
  const activeUsers = otherUsers.filter((candidate) => isActiveUser(candidate, now));
  const idleUsers = otherUsers.filter((candidate) => !isActiveUser(candidate, now));
  const showGroups = activeUsers.length > 0;

  // Start a conversation with any known account, online or not. The server
  // queues the message when the recipient is offline.
  const submitDraft = (event: FormEvent) => {
    event.preventDefault();
    const name = draft.trim().replace(/^@/, '');
    if (name.length === 0) return;
    if (user !== null && name === user.username) {
      setHint('This is your own account.');
      return;
    }
    if (directory.length > 0 && !directory.includes(name)) {
      setHint(`No user named "${name}".`);
      return;
    }
    setDraft('');
    setHint(null);
    onSelectUser(name);
  };

  const renderItems = (items: readonly UserInfo[], active: boolean) => (
    <div className="flex flex-col gap-1 px-2">
      {items.map((otherUser) => (
        <UserItem
          key={otherUser.userId}
          username={otherUser.username}
          isActive={active}
          isSelected={selectedUser === otherUser.username}
          onSelect={onSelectUser}
          onViewProfile={onViewProfile}
        />
      ))}
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <form onSubmit={submitDraft} className="shrink-0 px-3 pt-3 pb-2">
        <div className="flex gap-1.5">
          <input
            type="text"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setHint(null);
            }}
            placeholder="New message…"
            aria-label="Start a conversation"
            className="min-w-0 flex-1 rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/50 dark:bg-zinc-800/50 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 dark:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
          />
          <button
            type="submit"
            aria-label="Start conversation"
            className="flex shrink-0 items-center justify-center rounded-lg bg-indigo-600 px-3 text-white transition-colors hover:bg-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M22 2 11 13" />
              <path d="M22 2 15 22 11 13 2 9z" />
            </svg>
          </button>
        </div>
        {hint !== null && <p className="mt-1 text-xs text-amber-500">{hint}</p>}
      </form>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="flex items-center justify-between px-3 py-2">
          <span className="text-xs font-semibold text-zinc-500 dark:text-zinc-500 uppercase tracking-wider">
            Online
          </span>
          <span className="text-xs font-medium text-zinc-500 dark:text-zinc-500 bg-zinc-100 dark:bg-zinc-800 px-2 py-0.5 rounded-full">
            {otherUsers.length}
          </span>
        </div>
        {otherUsers.length === 0 ? (
          <p className="px-3 py-4 text-sm text-zinc-500 dark:text-zinc-500">
            No other users online
          </p>
        ) : (
          <>
            {showGroups && (
              <>
                <div className="flex items-center justify-between px-3 pb-1">
                  <span className="text-[11px] font-semibold text-emerald-500 uppercase tracking-wider">
                    Active now
                  </span>
                  <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-500 bg-zinc-100 dark:bg-zinc-800 px-1.5 py-0.5 rounded-full">
                    {activeUsers.length}
                  </span>
                </div>
                {renderItems(activeUsers, true)}
                {idleUsers.length > 0 && (
                  <div className="flex items-center justify-between px-3 pt-3 pb-1">
                    <span className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-500 uppercase tracking-wider">
                      Idle
                    </span>
                    <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-500 bg-zinc-100 dark:bg-zinc-800 px-1.5 py-0.5 rounded-full">
                      {idleUsers.length}
                    </span>
                  </div>
                )}
              </>
            )}
            {showGroups ? renderItems(idleUsers, false) : renderItems(otherUsers, false)}
          </>
        )}

        {offlinePeers.length > 0 && (
          <>
            <div className="flex items-center justify-between px-3 pt-4 pb-1">
              <span className="text-[11px] font-semibold text-indigo-400 uppercase tracking-wider">
                Conversations
              </span>
              <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-500 bg-zinc-100 dark:bg-zinc-800 px-1.5 py-0.5 rounded-full">
                {offlinePeers.length}
              </span>
            </div>
            <div className="flex flex-col gap-1 px-2 pb-2">
              {offlinePeers.map((peer) => (
                <UserItem
                  key={peer}
                  username={peer}
                  isActive={false}
                  isSelected={selectedUser === peer}
                  onSelect={onSelectUser}
                  onViewProfile={onViewProfile}
                />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
