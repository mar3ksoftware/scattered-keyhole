import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { canSaveGroupEdit, parseSelfDestructForm, toLocalInputValue } from '../lib/group-meta';
import type { GroupInfo } from '../types';
import { CONSTANTS } from '../types';

type SelfDestructPatch = {
  readonly destroyAt: number | null;
  readonly idleDays: number | null;
};

type EditGroupModalProps = {
  readonly group: GroupInfo;
  readonly onSave: (name: string, description: string) => void;
  readonly onClose: () => void;
  // Item 12.3: announce-channel toggle, owner/admin only (absent otherwise).
  readonly canToggleAnnounce?: boolean | undefined;
  readonly onToggleAnnounce?: ((enabled: boolean) => void) | undefined;
  // Item 15.2: details stay admin-only; moderators may open the modal
  // for the self-destruct section alone (server enforces the same split).
  readonly canEditDetails?: boolean | undefined;
  readonly canSetSelfDestruct?: boolean | undefined;
  readonly onApplySelfDestruct?: ((patch: SelfDestructPatch) => void) | undefined;
};

// Spec A: name + description edit form; Save stays disabled until both
// fields pass the same limits the server enforces. No optimistic apply —
// `group:updated` carries the full state back. Item 15.2 adds the
// moderator-gated self-destruct section (also full-state via
// `group:selfdestruct:changed`). Exported without the portal so the
// widget tests can render it (same split as CreateGroupForm).
export function EditGroupForm({
  group,
  onSave,
  onClose,
  canToggleAnnounce,
  onToggleAnnounce,
  canEditDetails = true,
  canSetSelfDestruct = false,
  onApplySelfDestruct,
}: EditGroupModalProps) {
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description);
  const [destroyAtLocal, setDestroyAtLocal] = useState(() =>
    group.destroyAt != null ? toLocalInputValue(group.destroyAt) : '',
  );
  const [idleInput, setIdleInput] = useState(() =>
    group.idleDays != null && group.idleDays > 0 ? String(group.idleDays) : '',
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const canSave = canEditDetails && canSaveGroupEdit(name, description);
  // Empty inputs mean "clear that rule"; anything present must parse to a
  // legal value or Apply stays disabled (never a silent clear).
  const selfDestructPatch = parseSelfDestructForm(destroyAtLocal, idleInput, Date.now());
  const showSelfDestruct = canSetSelfDestruct && onApplySelfDestruct !== undefined;

  return (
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
        {canEditDetails && (
          <>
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
          </>
        )}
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
        {showSelfDestruct && (
          <div
            className="mb-4 rounded-lg border border-zinc-200/60 dark:border-zinc-800/60 bg-zinc-50/40 dark:bg-zinc-900/40 px-3 py-2.5"
            data-testid="self-destruct-section"
          >
            <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200 mb-2">
              Self-destruct
            </p>
            <label
              className="block text-xs text-zinc-600 dark:text-zinc-400 mb-1"
              htmlFor="edit-group-destroy-at"
            >
              Destroy on date
            </label>
            <input
              id="edit-group-destroy-at"
              type="datetime-local"
              value={destroyAtLocal}
              min={toLocalInputValue(Date.now())}
              onChange={(event) => setDestroyAtLocal(event.target.value)}
              className="w-full bg-zinc-100/50 dark:bg-zinc-800/50 border border-zinc-300/50 dark:border-zinc-700/50 rounded-lg px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 mb-2"
            />
            <label
              className="block text-xs text-zinc-600 dark:text-zinc-400 mb-1"
              htmlFor="edit-group-idle-days"
            >
              Destroy after idle days
            </label>
            <input
              id="edit-group-idle-days"
              type="number"
              inputMode="numeric"
              min={0}
              max={CONSTANTS.MAX_SELF_DESTRUCT_IDLE_DAYS}
              value={idleInput}
              placeholder={`0-${CONSTANTS.MAX_SELF_DESTRUCT_IDLE_DAYS} (off)`}
              onChange={(event) => setIdleInput(event.target.value)}
              className="w-full bg-zinc-100/50 dark:bg-zinc-800/50 border border-zinc-300/50 dark:border-zinc-700/50 rounded-lg px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 mb-2"
            />
            <button
              type="button"
              onClick={() => {
                if (selfDestructPatch === null) return;
                onApplySelfDestruct?.(selfDestructPatch);
              }}
              disabled={selfDestructPatch === null}
              className="w-full bg-orange-600 hover:bg-orange-500 text-white rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:opacity-50"
            >
              Apply self-destruct
            </button>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm text-zinc-600 dark:text-zinc-400 hover:text-zinc-800 dark:text-zinc-200 transition-colors"
          >
            Cancel
          </button>
          {canEditDetails && (
            <button
              type="button"
              onClick={() => onSave(name, description)}
              disabled={!canSave}
              className="bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:opacity-50"
            >
              Save
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// Portal wrapper: dialogs cover the viewport even when an ancestor has a
// transform/filter (same reasoning as CreateGroupModal).
export function EditGroupModal(props: EditGroupModalProps) {
  return createPortal(<EditGroupForm {...props} />, document.body);
}
