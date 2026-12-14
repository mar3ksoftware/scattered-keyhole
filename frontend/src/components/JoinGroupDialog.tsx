import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useChat } from '../context/ChatContext';
import { inviteKeyHash, parseInviteLink } from '../lib/invite';

type JoinGroupDialogProps = {
  // Raw text from the ?join= query param (already URL-decoded once by the
  // router); the dialog parses it like any pasted link.
  readonly initialText?: string | null | undefined;
  readonly onClose: () => void;
};

// Item 12.1 — paste-to-join: accepts a full sk:// link or the ?join= URL
// form. Only base64url(sha256(key)) ever reaches the server.
export function JoinGroupDialog({ initialText, onClose }: JoinGroupDialogProps) {
  const { joinGroupViaLink, showError } = useChat();
  const [text, setText] = useState(initialText ?? '');
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleJoin = async () => {
    if (joining) return;
    const invite = parseInviteLink(text);
    if (invite === null) {
      showError('That does not look like a valid invite link');
      return;
    }
    setJoining(true);
    try {
      const keyHash = await inviteKeyHash(invite.key);
      joinGroupViaLink(invite.room, keyHash);
      onClose();
    } catch {
      showError('Could not read the invite link');
    } finally {
      setJoining(false);
    }
  };

  return createPortal(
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
        aria-label="Join a group"
        onClick={(e) => e.stopPropagation()}
        className="glass w-full max-w-sm rounded-2xl p-6 border border-zinc-300/50 dark:border-zinc-700/50"
      >
        <h2 className="mb-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
          Join a group
        </h2>
        <p className="mb-3 text-sm text-zinc-600 dark:text-zinc-400">
          Paste an invite link. The link key is hashed on this device — the server only ever sees
          the hash.
        </p>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          placeholder="sk://join?room=…&key=…"
          className="mb-3 w-full resize-none rounded-lg border border-zinc-300/60 dark:border-zinc-700/60 bg-white dark:bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
        />
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 px-4 py-2 text-sm text-zinc-700 dark:text-zinc-300 transition-colors hover:bg-zinc-100/60 dark:bg-zinc-800/60"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleJoin()}
            disabled={joining || text.trim().length === 0}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-indigo-500 disabled:opacity-50"
          >
            {joining ? 'Joining…' : 'Join'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
