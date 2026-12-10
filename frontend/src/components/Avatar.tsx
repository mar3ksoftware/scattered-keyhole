import { useEffect, useState, useSyncExternalStore } from 'react';
import { useChat } from '../context/ChatContext';
import {
  avatarVersion,
  fetchAvatarUrl,
  getAvatar,
  getFileUrl,
  subscribeAvatars,
} from '../lib/avatar';

type AvatarProps = {
  // The raw username the mapping is keyed by; null renders the fallback.
  readonly username: string | null;
  readonly size?: number;
  readonly className?: string | undefined;
};

// E2EE avatar (item 10.1): shows the decrypted image when the local
// mapping holds a fetchable blob, otherwise the first letter of the
// display name on a tinted circle. Never blocks or throws: a missing key,
// an expired blob or a user we never key-exchanged with all keep the
// letter placeholder. Tapping a loaded avatar opens the full (<=256 px)
// preview; the tap never leaks into the row behind it.
export function Avatar({ username, size = 32, className }: AvatarProps) {
  const { mediaToken, displayNameOf } = useChat();
  // Subscribes to the avatar store: every mapping change or completed
  // fetch re-renders this component (entry/url are re-read on render).
  useSyncExternalStore(subscribeAvatars, avatarVersion, avatarVersion);
  const entry = username !== null ? getAvatar(username) : undefined;
  const url = entry !== undefined ? getFileUrl(entry.f) : undefined;
  const [previewing, setPreviewing] = useState(false);

  useEffect(() => {
    if (entry === undefined || url !== undefined || !mediaToken) return;
    void fetchAvatarUrl(entry, mediaToken);
  }, [entry, url, mediaToken]);

  const label =
    username !== null ? (displayNameOf(username).trim() || username).charAt(0).toUpperCase() : '?';

  const circleClass = `inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full bg-indigo-500/15 text-indigo-500 dark:text-indigo-300 ${
    className ?? ''
  }`;
  const circleStyle = {
    width: size,
    height: size,
    fontSize: Math.max(10, Math.round(size * 0.42)),
  };

  if (url === undefined) {
    return (
      <span aria-hidden="true" className={circleClass} style={circleStyle}>
        <span className="font-semibold leading-none">{label}</span>
      </span>
    );
  }

  const displayName = username !== null ? displayNameOf(username) : '';

  return (
    <>
      <span
        className={`${circleClass} cursor-pointer`}
        style={circleStyle}
        role="button"
        tabIndex={0}
        aria-label={`View avatar of ${displayName}`}
        onClick={(event) => {
          event.stopPropagation();
          setPreviewing(true);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopPropagation();
            setPreviewing(true);
          }
        }}
      >
        <img src={url} alt="" className="h-full w-full object-cover" draggable={false} />
      </span>
      {previewing && (
        // Full-size (<=256 px) preview; click anywhere to dismiss.
        <div
          className="fixed inset-0 z-50 flex cursor-zoom-out items-center justify-center bg-black/70 p-6"
          onClick={() => setPreviewing(false)}
          role="presentation"
        >
          <img
            src={url}
            alt=""
            width={256}
            height={256}
            className="h-64 w-64 rounded-xl object-cover shadow-2xl"
            draggable={false}
          />
        </div>
      )}
    </>
  );
}
