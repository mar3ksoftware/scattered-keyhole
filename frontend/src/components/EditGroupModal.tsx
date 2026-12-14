import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { canSaveGroupEdit } from '../lib/group-meta';
import type { GroupInfo } from '../types';
import { CONSTANTS } from '../types';

type EditGroupModalProps = {
  readonly group: GroupInfo;
  readonly onSave: (name: string, description: string) => void;
  readonly onClose: () => void;
  // Item 12.3: announce-channel toggle, owner/admin only (absent otherwise).
  readonly canToggleAnnounce?: boolean | undefined;
  readonly onToggleAnnounce?: ((enabled: boolean) => void) | undefined;
};

// Spec A: name + description edit form; Save stays disabled until both
// fields pass the same limits the server enforces. No optimistic apply —
// `group:updated` carries the full state back.
export function EditGroupModal({
  group,
  onSave,
  onClose,
  canToggleAnnounce,
  onToggleAnnounce,
}: EditGroupModalProps) {
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const canSave = canSaveGroupEdit(name, description);

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-group-title"
        className="glass w-full max-w-md rounded-2xl p-6 border border-zinc-300/50 dark:border-zinc-700/50"
      >
        <h2
          id="edit-group-title"
          className="text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-4"
        >
          Edit group
        </h2>
        <label
          className="block text-sm text-zinc-600 dark:text-zinc-400 mb-1"
          htmlFor="edit-group-name"
        >
          Group name
        </label>
        <input
          id="edit-group-name"
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={CONSTANTS.MAX_GROUP_NAME_LENGTH}
          className="w-full bg-zinc-100/50 dark:bg-zinc-800/50 border border-zinc-300/50 dark:border-zinc-700/50 rounded-lg px-4 py-2.5 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 mb-4"
        />
        <label
          className="block text-sm text-zinc-600 dark:text-zinc-400 mb-1"
          htmlFor="edit-group-description"
        >
          Description
        </label>
        <textarea
          id="edit-group-description"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          maxLength={CONSTANTS.MAX_GROUP_DESCRIPTION_LENGTH}
          rows={3}
          className="w-full resize-none bg-zinc-100/50 dark:bg-zinc-800/50 border border-zinc-300/50 dark:border-zinc-700/50 rounded-lg px-4 py-2.5 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 mb-4"
        />
        {canToggleAnnounce === true && onToggleAnnounce !== undefined && (
          <label className="mb-4 flex cursor-pointer items-start gap-2 rounded-lg border border-zinc-200/60 dark:border-zinc-800/60 bg-zinc-50/40 dark:bg-zinc-900/40 px-3 py-2.5">
            <input
              type="checkbox"
              checked={group.announceOnly}
              onChange={(event) => onToggleAnnounce(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-zinc-400 accent-indigo-500"
            />
            <span className="min-w-0">
              <span className="block text-sm text-zinc-800 dark:text-zinc-200">
                Announcements only
              </span>
              <span className="block text-xs text-zinc-500 dark:text-zinc-500">
                Only owner and admins can post; members just read.
              </span>
            </span>
          </label>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm text-zinc-600 dark:text-zinc-400 hover:text-zinc-800 dark:text-zinc-200 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onSave(name, description)}
            disabled={!canSave}
            className="bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:opacity-50"
          >
            Save
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
