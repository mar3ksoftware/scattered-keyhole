import { useChat } from '../context/ChatContext';
import type { UserInfo } from '../types';
import { UserItem } from './UserItem';

type UserListProps = {
  readonly users: readonly UserInfo[];
  readonly selectedUser: string | null;
  readonly onSelectUser: (username: string) => void;
  readonly onViewProfile?: ((username: string) => void) | undefined;
};

export function UserList({ users, selectedUser, onSelectUser, onViewProfile }: UserListProps) {
  const { user } = useChat();
  const otherUsers =
    user === null ? users : users.filter((candidate) => candidate.username !== user.username);

  return (
    <div className="flex flex-col flex-1 overflow-y-auto">
      <div className="flex items-center justify-between px-3 py-2">
        <span className="text-xs font-semibold text-zinc-500 dark:text-zinc-500 dark:text-zinc-500 uppercase tracking-wider">Online</span>
        <span className="text-xs font-medium text-zinc-500 dark:text-zinc-500 dark:text-zinc-500 bg-zinc-100 dark:bg-zinc-800 px-2 py-0.5 rounded-full">
          {otherUsers.length}
        </span>
      </div>
      {otherUsers.length === 0 ? (
        <p className="px-3 py-4 text-sm text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">No other users online</p>
      ) : (
        <div className="flex flex-col gap-1 px-2">
          {otherUsers.map((otherUser) => (
            <UserItem
              key={otherUser.userId}
              user={otherUser}
              isSelected={selectedUser === otherUser.username}
              onSelect={onSelectUser}
              onViewProfile={onViewProfile}
            />
          ))}
        </div>
      )}
    </div>
  );
}
