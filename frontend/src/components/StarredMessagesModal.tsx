import { createPortal } from 'react-dom';
import { useChat } from '../context/ChatContext';

type StarredMessagesModalProps = {
  readonly isOpen: boolean;
  readonly onClose: () => void;
};

export function StarredMessagesModal({ isOpen, onClose }: StarredMessagesModalProps) {
  const { messages, groupMessages, starredIds } = useChat();
  if (!isOpen) return null;

  // Collect starred messages from the currently loaded conversations.
  const all = [...messages, ...groupMessages];
  const starred = all.filter((m) => starredIds.has(m.id));

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="starred-title"
        onClick={(e) => e.stopPropagation()}
        className="glass flex max-h-[80vh] w-full max-w-lg flex-col rounded-2xl border border-zinc-300/50 dark:border-zinc-700/50"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-zinc-200/60 dark:border-zinc-800/60 px-6 py-4">
          <h2 id="starred-title" className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
            Starred messages ({starred.length})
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
          {starred.length === 0 ? (
            <p className="text-sm text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">
              No starred messages yet.
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              {starred.map((m) => (
                <div
                  key={m.id}
                  className="rounded-lg border border-zinc-200/60 dark:border-zinc-800/60 bg-zinc-50/40 dark:bg-zinc-900/40 p-3"
                >
                  <p className="mb-1 text-xs text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">
                    {m.fromUsername} · {new Date(m.timestamp).toLocaleString()}
                  </p>
                  <p className="text-sm text-zinc-800 dark:text-zinc-200">
                    {m.body ?? m.plaintext}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
