type MessageActionMenuProps = {
  readonly canReply: boolean;
  readonly canReact: boolean;
  readonly canEdit: boolean;
  readonly canDelete: boolean;
  readonly canRedact: boolean;
  // From lib/pinMenuLabel: `Pin message` / `Unpin message` / null (spec B).
  readonly pinLabel: 'Pin message' | 'Unpin message' | null;
  readonly isStarred: boolean;
  readonly hasThread: boolean;
  readonly onReply: () => void;
  readonly onReact: () => void;
  readonly onEdit: () => void;
  readonly onDelete: () => void;
  readonly onRedact: () => void;
  readonly onPin: () => void;
  readonly onStar: () => void;
  readonly onViewThread: () => void;
  // Item 12.4: report entry (message kind); absent where reporting is
  // not applicable (e.g. own messages).
  readonly onReport?: (() => void) | undefined;
};

// The hover menu's entries (reply/react/edit/pin/delete). Split out of
// MessageBubble so widget tests can render the entries without a click.
export function MessageActionMenu({
  canReply,
  canReact,
  canEdit,
  canDelete,
  canRedact,
  pinLabel,
  isStarred,
  hasThread,
  onReply,
  onReact,
  onEdit,
  onDelete,
  onRedact,
  onPin,
  onStar,
  onViewThread,
  onReport,
}: MessageActionMenuProps) {
  return (
    <>
      <button
        type="button"
        onClick={onReply}
        disabled={!canReply}
        className="w-full px-3 py-1.5 text-left text-sm text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100/70 dark:bg-zinc-800/70 rounded-md disabled:opacity-40"
      >
        Reply
      </button>
      <button
        type="button"
        onClick={onReact}
        disabled={!canReact}
        className="w-full px-3 py-1.5 text-left text-sm text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100/70 dark:bg-zinc-800/70 rounded-md disabled:opacity-40"
      >
        React
      </button>
      {canEdit && (
        <button
          type="button"
          onClick={onEdit}
          className="w-full px-3 py-1.5 text-left text-sm text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100/70 dark:bg-zinc-800/70 rounded-md"
        >
          Edit
        </button>
      )}
      {pinLabel !== null && (
        <button
          type="button"
          onClick={onPin}
          className="w-full px-3 py-1.5 text-left text-sm text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100/70 dark:bg-zinc-800/70 rounded-md"
        >
          {pinLabel}
        </button>
      )}
      <button
        type="button"
        onClick={onStar}
        className="w-full px-3 py-1.5 text-left text-sm text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100/70 dark:bg-zinc-800/70 rounded-md"
      >
        {isStarred ? 'Unstar' : 'Star'}
      </button>
      {hasThread && (
        <button
          type="button"
          onClick={onViewThread}
          className="w-full px-3 py-1.5 text-left text-sm text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100/70 dark:bg-zinc-800/70 rounded-md"
        >
          View thread
        </button>
      )}
      {onReport !== undefined && (
        <button
          type="button"
          onClick={onReport}
          className="w-full px-3 py-1.5 text-left text-sm text-rose-400 hover:bg-zinc-100/70 dark:bg-zinc-800/70 rounded-md"
        >
          Report
        </button>
      )}
      {canDelete && (
        <button
          type="button"
          onClick={onDelete}
          className="w-full px-3 py-1.5 text-left text-sm text-rose-400 hover:bg-zinc-100/70 dark:bg-zinc-800/70 rounded-md"
        >
          Delete
        </button>
      )}
      {canRedact && (
        <button
          type="button"
          onClick={onRedact}
          className="w-full px-3 py-1.5 text-left text-sm text-rose-400 hover:bg-zinc-100/70 dark:bg-zinc-800/70 rounded-md"
        >
          Delete for everyone
        </button>
      )}
    </>
  );
}
