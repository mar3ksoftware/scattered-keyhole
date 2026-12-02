import { useEffect, useState } from 'react';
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
  const { user } = useChat();
  const [, setTick] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setTick((value) => value + 1), TICK_MS);
    return () => clearInterval(id);
  }, []);

  const otherUsers =
    user === null ? users : users.filter((candidate) => candidate.username !== user.username);

  const now = Date.now();
  const activeUsers = otherUsers.filter((candidate) => isActiveUser(candidate, now));
  const idleUsers = otherUsers.filter((candidate) => !isActiveUser(candidate, now));
  const showGroups = activeUsers.length > 0;

  const renderItems = (items: readonly UserInfo[], active: boolean) => (
    <div className="flex flex-col gap-1 px-2">
      {items.map((otherUser) => (
        <UserItem
          key={otherUser.userId}
          user={otherUser}
          isActive={active}
          isSelected={selectedUser === otherUser.username}
          onSelect={onSelectUser}
          onViewProfile={onViewProfile}
        />
      ))}
    </div>
  );

  return (
    <div className="flex flex-col flex-1 overflow-y-auto">
      <div className="flex items-center justify-between px-3 py-2">
        <span className="text-xs font-semibold text-zinc-500 dark:text-zinc-500 uppercase tracking-wider">
          Online
        </span>
        <span className="text-xs font-medium text-zinc-500 dark:text-zinc-500 bg-zinc-100 dark:bg-zinc-800 px-2 py-0.5 rounded-full">
          {otherUsers.length}
        </span>
      </div>
      {otherUsers.length === 0 ? (
        <p className="px-3 py-4 text-sm text-zinc-500 dark:text-zinc-500">No other users online</p>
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
    </div>
  );
}
