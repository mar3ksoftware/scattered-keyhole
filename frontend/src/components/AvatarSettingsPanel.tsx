import type { ChangeEvent } from 'react';
import { useCallback, useRef, useSyncExternalStore } from 'react';
import { useChat } from '../context/ChatContext';
import { getAvatar, subscribeAvatars } from '../lib/avatar';
import { Avatar } from './Avatar';

// Settings > Account: avatar preview, choose/remove control and the
// privacy disclosure (item 10.1). Kept out of the modal body so it renders
// without the DOM portal (node tests).
export function AvatarSettingsPanel() {
  const { user, setAvatar, removeAvatar } = useChat();
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const hasAvatar = useSyncExternalStore(
    subscribeAvatars,
    () => (user !== null ? getAvatar(user.username) !== undefined : false),
    () => false,
  );

  // Item 10.1: the pipeline (crop/resize/re-encode/encrypt/upload) runs in
  // setAvatar; failures surface through the app's error banner.
  const handleAvatarFile = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file !== undefined) void setAvatar(file);
    },
    [setAvatar],
  );

  return (
    <div className="flex items-start gap-4">
      <Avatar username={user?.username ?? null} size={64} />
      <div className="flex min-w-0 flex-col gap-2">
        <span className="text-xs font-semibold text-zinc-500 dark:text-zinc-500 uppercase tracking-wider">
          Avatar
        </span>
        <input
          ref={avatarInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={handleAvatarFile}
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => avatarInputRef.current?.click()}
            className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500"
          >
            Choose photo
          </button>
          <button
            type="button"
            onClick={() => void removeAvatar()}
            disabled={!hasAvatar}
            className="rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 transition-colors hover:bg-zinc-100/60 dark:hover:bg-zinc-800/60 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Remove avatar
          </button>
        </div>
        <p className="max-w-md text-xs text-zinc-500 dark:text-zinc-500">
          Your avatar is encrypted on your device before upload. The server stores only an
          unreadable blob it cannot decrypt, and it never learns which image is yours. Contacts
          decrypt it with keys exchanged in chat. Avatars are off until you choose one.
        </p>
      </div>
    </div>
  );
}
