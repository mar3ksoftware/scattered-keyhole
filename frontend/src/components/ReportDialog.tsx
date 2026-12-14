import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useChat } from '../context/ChatContext';

type ReportDialogProps = {
  readonly kind: 'user' | 'message';
  readonly target: string;
  readonly targetId?: string | undefined;
  readonly onClose: () => void;
};

const REASONS = [
  { value: 'spam', label: 'Spam' },
  { value: 'abuse', label: 'Abuse' },
  { value: 'other', label: 'Other' },
] as const;

// Item 12.4 — reason chips only (enum, no free text): the server stores a
// salted hash row and answers with a generic ack.
export function ReportDialog({ kind, target, targetId, onClose }: ReportDialogProps) {
  const { sendReport } = useChat();
  const [reason, setReason] = useState<(typeof REASONS)[number]['value'] | null>(null);
  const [sent, setSent] = useState(false);

  const submit = () => {
    if (reason === null || sent) return;
    sendReport({ kind, target, ...(targetId !== undefined ? { targetId } : {}), reason });
    setSent(true);
    setTimeout(onClose, 700);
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
        aria-label="Report"
        onClick={(e) => e.stopPropagation()}
        className="glass w-full max-w-xs rounded-2xl p-5 border border-zinc-300/50 dark:border-zinc-700/50"
      >
        <h2 className="mb-1 text-base font-semibold text-zinc-900 dark:text-zinc-100">
          Report {kind === 'user' ? 'user' : 'message'}
        </h2>
        <p className="mb-3 break-all text-xs text-zinc-500 dark:text-zinc-500">{target}</p>
        <p className="mb-2 text-xs text-zinc-600 dark:text-zinc-400">
          Only a hashed record is stored — no reason text, no content.
        </p>
        <div className="mb-4 flex gap-2" role="radiogroup" aria-label="Report reason">
          {REASONS.map((entry) => (
            <button
              key={entry.value}
              type="button"
              role="radio"
              aria-checked={reason === entry.value}
              onClick={() => setReason(entry.value)}
              disabled={sent}
              className={`flex-1 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                reason === entry.value
                  ? 'border-indigo-400 bg-indigo-500/25 text-indigo-200'
                  : 'border-zinc-300/60 dark:border-zinc-700/60 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100/70 dark:bg-zinc-800/70'
              }`}
            >
              {entry.label}
            </button>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 px-3 py-1.5 text-sm text-zinc-700 dark:text-zinc-300 transition-colors hover:bg-zinc-100/60 dark:bg-zinc-800/60"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={reason === null || sent}
            className="rounded-lg bg-rose-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-rose-500 disabled:opacity-50"
          >
            {sent ? 'Sent ✓' : 'Report'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
