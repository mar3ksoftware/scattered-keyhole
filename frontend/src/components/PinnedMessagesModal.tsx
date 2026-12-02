import { createPortal } from 'react-dom';
import { useChat } from '../context/ChatContext';
import { replyExcerptFor } from '../lib/envelope';
import { isAdminOf } from '../lib/permissions';
import type { ConversationTarget, DecryptedGroupMessage, DecryptedMessage } from '../types';

type PinnedMessagesModalProps = {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly onSelect: (target: ConversationTarget) => void;
};

type PinnedEntry = {
  readonly key: string;
  readonly target: ConversationTarget;
  readonly message: DecryptedMessage | DecryptedGroupMessage;
};

function targetForKey(key: string): ConversationTarget | null {
  if (key.startsWith('group:')) return { kind: 'group', groupId: key.slice('group:'.length) };
  if (key.startsWith('dm:')) return { kind: 'dm', username: key.slice('dm:'.length) };
  return null;
}

export function PinnedMessagesModal({ isOpen, onClose, onSelect }: PinnedMessagesModalProps) {
  if (!isOpen) return null;
  return createPortal(
    <PinnedMessagesDialog onClose={onClose} onSelect={onSelect} />,
    document.body,
  );
}

/** The dialog body, split out so tests can render it without a DOM portal. */
export function PinnedMessagesDialog({
  onClose,
  onSelect,
}: Pick<PinnedMessagesModalProps, 'onClose' | 'onSelect'>) {
  const { pins, messages, groupMessages, groups, user, displayNameOf, sendPin } = useChat();

  // One slot per conversation (spec B); resolve each slot's target inside the
  // loaded history. Slots whose message is gone should not exist (tombstones
  // and purges clear them), but skip defensively rather than render a ghost.
  const entries: PinnedEntry[] = [];
  for (const [key, targetId] of Object.entries(pins)) {
    const target = targetForKey(key);
    if (target === null) continue;
    const message = key.startsWith('group:')
      ? groupMessages.find((m) => m.id === targetId && m.groupId === key.slice(6))
      : messages.find(
          (m) =>
            m.id === targetId && (m.fromUsername === key.slice(3) || m.toUsername === key.slice(3)),
        );
    if (message === undefined || message.deleted) continue;
    entries.push({ key, target, message });
  }

  const labelFor = (target: ConversationTarget): string =>
    target.kind === 'dm'
      ? displayNameOf(target.username)
      : (groups.find((g) => g.groupId === target.groupId)?.name ?? 'Group');

  const canUnpinFor = (target: ConversationTarget): boolean =>
    user !== null && isAdminOf(groups, user.username, target);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pinned-title"
        onClick={(e) => e.stopPropagation()}
        className="glass flex max-h-[80vh] w-full max-w-lg flex-col rounded-2xl border border-zinc-300/50 dark:border-zinc-700/50"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-zinc-200/60 dark:border-zinc-800/60 px-6 py-4">
          <h2 id="pinned-title" className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
            Pinned messages ({entries.length})
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-sm text-zinc-600 dark:text-zinc-400 transition-colors hover:text-zinc-800 dark:text-zinc-200"
          >
            Close
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          {entries.length === 0 ? (
            <p className="text-sm text-zinc-500 dark:text-zinc-500">No pinned messages yet.</p>
          ) : (
            <div className="flex flex-col gap-3">
              {entries.map(({ key, target, message }) => (
                <div
                  key={key}
                  className="rounded-lg border border-zinc-200/60 dark:border-zinc-800/60 bg-zinc-50/40 dark:bg-zinc-900/40 p-3"
                >
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onSelect(target);
                        onClose();
                      }}
                      className="min-w-0 truncate text-left text-xs font-medium text-indigo-600 transition-colors hover:text-indigo-700 dark:text-indigo-400 dark:hover:text-indigo-300"
                    >
                      {labelFor(target)}
                    </button>
                    {canUnpinFor(target) && (
                      <button
                        type="button"
                        onClick={() => sendPin(target, message.id, false)}
                        className="shrink-0 rounded-md px-2 py-0.5 text-xs text-zinc-600 transition-colors hover:bg-zinc-100/70 dark:bg-zinc-800/70 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                      >
                        Unpin
                      </button>
                    )}
                  </div>
                  <p className="mb-1 text-xs text-zinc-500 dark:text-zinc-500">
                    {message.fromUsername} · {new Date(message.timestamp).toLocaleString()}
                  </p>
                  <p className="text-sm text-zinc-800 dark:text-zinc-200">
                    {replyExcerptFor(message.body, message.media ?? null, message.poll ?? null)}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
