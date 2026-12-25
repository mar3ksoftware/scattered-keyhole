import { useEffect, useRef, useState } from 'react';
import { CALL_CHAT_MAX_CHARS, type CallChatMessage } from '../lib/call-chat';

type CallChatPanelProps = {
  readonly messages: readonly CallChatMessage[];
  readonly onSend: (text: string) => Promise<boolean>;
  // Rendered as a close affordance in the group overlay's side panel.
  readonly onClose?: (() => void) | undefined;
};

// In-call transcript (Item 13): component state only — the parent wipes it
// when the call ends. 500-char cap, no history outside the call.
export function CallChatPanel({ messages, onSend, onClose }: CallChatPanelProps) {
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on every new message, not on identity change
  useEffect(() => {
    const element = listRef.current;
    if (element !== null) element.scrollTop = element.scrollHeight;
  }, [messages.length]);

  const submit = async (): Promise<void> => {
    const text = draft.trim();
    if (text.length === 0) return;
    setDraft('');
    const sent = await onSend(text);
    // Put the text back when the send failed (session not ready) so the
    // user does not lose what they typed; the error toast already fired.
    if (!sent) setDraft(text);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between border-b border-zinc-200/60 dark:border-zinc-800/60 px-3 py-1.5">
        <span className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
          In-call chat
        </span>
        {onClose !== undefined && (
          <button
            type="button"
            aria-label="Close call chat"
            onClick={onClose}
            className="rounded px-1.5 text-sm text-zinc-500 transition-colors hover:text-zinc-800 dark:hover:text-zinc-200"
          >
            ✕
          </button>
        )}
      </div>
      <div
        ref={listRef}
        className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-3 py-2"
        aria-live="polite"
      >
        {messages.length === 0 && (
          <p className="text-xs text-zinc-500 dark:text-zinc-500">
            Messages live only in this call — nothing is stored.
          </p>
        )}
        {messages.map((message) => (
          <div
            key={message.id}
            className={`max-w-[85%] rounded-lg px-2 py-1 text-sm ${
              message.self
                ? 'ml-auto bg-emerald-600/85 text-white'
                : 'bg-zinc-200/80 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200'
            }`}
          >
            {!message.self && (
              <span className="block text-[10px] font-semibold text-zinc-500 dark:text-zinc-400">
                {message.fromUsername}
              </span>
            )}
            <span className="break-words whitespace-pre-wrap">{message.text}</span>
          </div>
        ))}
      </div>
      <form
        className="flex shrink-0 gap-2 border-t border-zinc-200/60 dark:border-zinc-800/60 p-2"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value.slice(0, CALL_CHAT_MAX_CHARS))}
          placeholder="Message the call…"
          maxLength={CALL_CHAT_MAX_CHARS}
          aria-label="Message the call"
          className="min-w-0 flex-1 rounded-lg border border-zinc-300 bg-zinc-100/60 px-2.5 py-1.5 text-sm text-zinc-900 placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-100"
        />
        <button
          type="submit"
          disabled={draft.trim().length === 0}
          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Send
        </button>
      </form>
    </div>
  );
}
