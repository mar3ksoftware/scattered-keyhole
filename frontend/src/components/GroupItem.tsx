import { useSyncExternalStore } from 'react';
import { useChat } from '../context/ChatContext';
import { getAvatar, subscribeAvatars } from '../lib/avatar';
import type { GroupInfo } from '../types';
import { Avatar } from './Avatar';

type GroupItemProps = {
  readonly group: GroupInfo;
  readonly isSelected: boolean;
  readonly onSelect: (groupId: string) => void;
};

export function GroupItem({ group, isSelected, onSelect }: GroupItemProps) {
  const { unread } = useChat();
  const entry = unread[`group:${group.groupId}`];
  const count = entry?.count ?? 0;
  // Group list shows member avatars when any member has one (item 10.1);
  // until then the familiar # glyph stays put.
  const avatarMembers = () =>
    group.members.filter((member) => getAvatar(member.username) !== undefined);
  const showMemberAvatars = useSyncExternalStore(
    subscribeAvatars,
    () => avatarMembers().length > 0,
    () => avatarMembers().length > 0,
  );

  return (
    <button
      type="button"
      onClick={() => onSelect(group.groupId)}
      className={`flex items-center gap-3 px-4 py-2.5 text-left transition-colors rounded-lg mx-2 ${
        isSelected
          ? 'bg-indigo-600/20 text-indigo-300'
          : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100/50 dark:bg-zinc-800/50 hover:text-zinc-900 dark:text-zinc-100'
      }`}
    >
      {showMemberAvatars ? (
        <span className="flex shrink-0 -space-x-1.5">
          {avatarMembers()
            .slice(0, 3)
            .map((member) => (
              <Avatar
                key={member.username}
                username={member.username}
                size={20}
                className="ring-1 ring-white dark:ring-zinc-950"
              />
            ))}
        </span>
      ) : (
        <span className="text-lg">#</span>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium truncate">{group.name}</p>
        <p className="text-xs text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">
          {group.members.length} members
        </p>
      </div>
      {count > 0 && (
        <span
          className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-white ${
            entry?.mention === true ? 'bg-sky-500' : 'bg-indigo-500'
          }`}
        >
          {count > 99 ? '99+' : count}
        </span>
      )}
    </button>
  );
}
