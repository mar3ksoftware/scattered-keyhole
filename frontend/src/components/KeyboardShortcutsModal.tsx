import { useEffect } from 'react';
import { createPortal } from 'react-dom';

type KeyboardShortcutsModalProps = {
  readonly isOpen: boolean;
  readonly onClose: () => void;
};

const SHORTCUTS: readonly { readonly keys: string; readonly description: string }[] = [
  { keys: 'Enter', description: 'Send message' },
  { keys: 'Shift + Enter', description: 'New line in composer' },
  { keys: 'Esc', description: 'Close modal / cancel reply' },
  { keys: 'Ctrl/Cmd + K', description: 'Focus search' },
  { keys: '?', description: 'Show this help' },
  { keys: '↑ / ↓', description: 'Navigate messages' },
  { keys: 'R', description: 'Reply to selected message' },
  { keys: 'E', description: 'Edit own message' },
  { keys: 'Del', description: 'Delete own message' },
];

export function KeyboardShortcutsModal({ isOpen, onClose }: KeyboardShortcutsModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
        className="glass w-full max-w-md rounded-2xl p-6 border border-zinc-300/50 dark:border-zinc-700/50"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2
            id="shortcuts-title"
            className="text-lg font-semibold text-zinc-900 dark:text-zinc-100"
          >
            Keyboard shortcuts
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-sm text-zinc-600 dark:text-zinc-400 transition-colors hover:text-zinc-800 dark:text-zinc-200"
          >
            Close
          </button>
        </div>
        <ul className="flex flex-col gap-2">
          {SHORTCUTS.map((s) => (
            <li key={s.keys} className="flex items-center justify-between gap-4">
              <kbd className="rounded-md border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/50 dark:bg-zinc-800/50 px-2 py-1 text-xs font-mono text-zinc-800 dark:text-zinc-200">
                {s.keys}
              </kbd>
              <span className="text-sm text-zinc-600 dark:text-zinc-400">{s.description}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>,
    document.body,
  );
}
