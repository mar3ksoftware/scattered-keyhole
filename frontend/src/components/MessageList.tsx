import { useCallback, useEffect, useRef, useState } from 'react';
import type { DecryptedGroupMessage, DecryptedMessage, ReplyRef } from '../types';
import { MessageBubble } from './MessageBubble';

type MessageListProps = {
  readonly messages: readonly (DecryptedMessage | DecryptedGroupMessage)[];
  readonly onReply: (reply: ReplyRef) => void;
  readonly hasThread?: ((id: string) => boolean) | undefined;
  readonly onViewThread?: ((message: DecryptedMessage | DecryptedGroupMessage) => void) | undefined;
};

const NEAR_BOTTOM_PX = 120;

export function MessageList({ messages, onReply, hasThread, onViewThread }: MessageListProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const [showScrollButton, setShowScrollButton] = useState(false);

  const scrollToBottom = useCallback(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  // Auto-scroll on new messages only if the user is already near the bottom.
  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const nearBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight < NEAR_BOTTOM_PX;
    if (nearBottom) {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, []);

  // Track scroll position to toggle the "scroll to bottom" button.
  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const onScroll = () => {
      const nearBottom =
        container.scrollHeight - container.scrollTop - container.clientHeight < NEAR_BOTTOM_PX;
      setShowScrollButton(!nearBottom && messages.length > 0);
    };
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => container.removeEventListener('scroll', onScroll);
  }, [messages.length]);

  if (messages.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <p className="text-zinc-500 dark:text-zinc-500 dark:text-zinc-500 text-sm">Start of conversation</p>
      </div>
    );
  }

  return (
    <div className="relative flex-1 min-h-0">
      <div ref={containerRef} className="h-full overflow-y-auto p-4 space-y-3">
        {messages.map((message) => (
          <MessageBubble
            key={message.id}
            message={message}
            showSender={'groupId' in message}
            onReply={onReply}
            hasThread={hasThread !== undefined && hasThread(message.id)}
            onViewThread={onViewThread !== undefined ? () => onViewThread(message) : undefined}
          />
        ))}
        <div ref={endRef} />
      </div>
      {showScrollButton && (
        <button
          type="button"
          onClick={scrollToBottom}
          aria-label="Scroll to bottom"
          className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-zinc-100/90 dark:bg-zinc-800/90 px-4 py-2 text-xs font-medium text-zinc-800 dark:text-zinc-200 shadow-lg backdrop-blur transition-colors hover:bg-zinc-200/90 dark:bg-zinc-700/90"
        >
          ↓ New messages
        </button>
      )}
    </div>
  );
}
