import { useChat } from '../context/ChatContext';
import { Avatar } from './Avatar';

type UserItemProps = {
  readonly username: string;
  readonly isActive: boolean;
  readonly isSelected: boolean;
  readonly onSelect: (username: string) => void;
  readonly onViewProfile?: ((username: string) => void) | undefined;
};

export function UserItem({
  username,
  isActive,
  isSelected,
  onSelect,
  onViewProfile,
}: UserItemProps) {
  const { unread, displayNameOf } = useChat();
  const entry = unread[`dm:${username}`];
  const count = entry?.count ?? 0;
  const displayName = displayNameOf(username);

  return (
    <div
      className={`flex items-center gap-2 px-3 py-2 rounded-lg transition-colors border ${
        isSelected
          ? 'bg-indigo-600/20 border-indigo-500/30'
          : 'hover:bg-zinc-100/50 dark:bg-zinc-800/50 border-transparent'
      }`}
    >
      <button
        type="button"
        onClick={() => onSelect(username)}
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
      >
        <Avatar username={username} size={28} />
        <span
          className={`w-2 h-2 rounded-full shrink-0 ${
            isActive ? 'bg-emerald-400' : 'bg-zinc-400 dark:bg-zinc-600'
          }`}
          title={isActive ? 'Active now' : 'Idle'}
        />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">
            {displayName}
          </span>
          {displayName !== username && (
            <span className="block text-xs text-zinc-500 dark:text-zinc-500 dark:text-zinc-500 truncate">
              {username}
            </span>
          )}
        </span>
      </button>
      {onViewProfile !== undefined && (
        <button
          type="button"
          onClick={() => onViewProfile(username)}
          aria-label={`View profile of ${username}`}
          className="shrink-0 rounded-lg p-1 text-zinc-500 dark:text-zinc-500 dark:text-zinc-500 transition-colors hover:bg-zinc-100/60 dark:bg-zinc-800/60 hover:text-zinc-800 dark:text-zinc-200"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="8" r="4" />
            <path d="M20 21a8 8 0 0 0-16 0" />
          </svg>
        </button>
      )}
      {count > 0 && (
        <span
          className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-white ${
            entry?.mention === true ? 'bg-sky-500' : 'bg-indigo-500'
          }`}
        >
          {count > 99 ? '99+' : count}
        </span>
      )}
    </div>
  );
}
