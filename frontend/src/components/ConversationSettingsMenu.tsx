import { TIMER_OPTIONS } from '../lib/timer';
import type { CallTopology } from '../types';

type ConversationSettingsMenuProps = {
  // Current conversation timer in seconds; one of the presets is checked.
  readonly timerSeconds: number;
  // Groups: visible to all members, only admins may change the value (spec C).
  readonly disabled?: boolean | undefined;
  // Privacy-only mode: "Off" is unavailable and the default is spelled out.
  readonly privacyOnly?: boolean | undefined;
  readonly onSelect: (seconds: number) => void;
  readonly canEditGroup?: boolean | undefined;
  readonly onEditGroup?: (() => void) | undefined;
  // Admin-only group call topology switch; absent outside groups and for
  // non-admins, so the control never renders for them.
  readonly topology?: CallTopology | undefined;
  readonly onSelectTopology?: ((topology: CallTopology) => void) | undefined;
  // Admin-only persistence toggle (Item 7); absent outside groups / non-admins.
  readonly persistent?: boolean | undefined;
  readonly onSelectPersistent?: ((persistent: boolean) => void) | undefined;
  // Item 11.3: opens the conversation gallery; provided for every
  // conversation with a target (DM or group).
  readonly onOpenMedia?: (() => void) | undefined;
  // Item 12.1: opens the invite manager; provided for moderator+ in groups.
  readonly onOpenInvites?: (() => void) | undefined;
};

const TOPOLOGY_CHOICES: readonly { readonly value: CallTopology; readonly label: string }[] = [
  { value: 'mesh', label: 'Mesh' },
  { value: 'sfu', label: 'SFU' },
];

// The header dropdown panel: timer label, the four preset options, and the
// admin-only `Edit group` entry. Split out of ChatHeader so widget tests can
// render it without simulating a click first.
export function ConversationSettingsMenu({
  timerSeconds,
  disabled,
  privacyOnly,
  onSelect,
  canEditGroup,
  onEditGroup,
  topology,
  onSelectTopology,
  persistent,
  onSelectPersistent,
  onOpenMedia,
  onOpenInvites,
}: ConversationSettingsMenuProps) {
  return (
    <div
      role="menu"
      aria-label="Disappearing messages"
      className="absolute right-0 top-full z-40 mt-1 w-44 rounded-lg border border-zinc-300/70 dark:border-zinc-700/70 bg-zinc-50 dark:bg-zinc-900 p-1 shadow-xl"
    >
      <p className="px-2 py-1 text-xs font-medium text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">
        Disappearing messages
      </p>
      {privacyOnly === true && (
        <p className="px-2 pb-1 text-xs text-zinc-500 dark:text-zinc-500">
          Privacy mode: conversations without a timer disappear after 24 hours.
        </p>
      )}
      {TIMER_OPTIONS.map((option) => (
        <button
          key={option.seconds}
          type="button"
          role="menuitemradio"
          aria-checked={timerSeconds === option.seconds}
          disabled={disabled === true || (privacyOnly === true && option.seconds === 0)}
          onClick={() => onSelect(option.seconds)}
          className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100/70 dark:bg-zinc-800/70 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {option.label}
          {timerSeconds === option.seconds && (
            <span aria-hidden="true" className="text-indigo-400">
              ✓
            </span>
          )}
        </button>
      ))}
      {onSelectTopology !== undefined && (
        <>
          <p className="mt-1 border-t border-zinc-200 dark:border-zinc-800 px-2 pt-2 pb-1 text-xs font-medium text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">
            Call topology
          </p>
          {TOPOLOGY_CHOICES.map((choice) => (
            <button
              key={choice.value}
              type="button"
              role="menuitemradio"
              aria-checked={topology === choice.value}
              onClick={() => onSelectTopology(choice.value)}
              className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100/70 dark:bg-zinc-800/70"
            >
              {choice.label}
              {topology === choice.value && (
                <span aria-hidden="true" className="text-indigo-400">
                  ✓
                </span>
              )}
            </button>
          ))}
        </>
      )}
      {onSelectPersistent !== undefined && (
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={persistent === true}
          onClick={() => onSelectPersistent(!(persistent === true))}
          className="mt-1 flex w-full items-center justify-between rounded-md border-t border-zinc-200 dark:border-zinc-800 px-2 py-1.5 text-left text-sm text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100/70 dark:bg-zinc-800/70"
        >
          Persistent history
          {persistent === true && (
            <span aria-hidden="true" className="text-indigo-400">
              ✓
            </span>
          )}
        </button>
      )}
      {onOpenMedia !== undefined && (
        <button
          type="button"
          role="menuitem"
          onClick={onOpenMedia}
          className="mt-1 w-full rounded-md border-t border-zinc-200 dark:border-zinc-800 px-2 py-1.5 text-left text-sm text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100/70 dark:bg-zinc-800/70"
        >
          Media &amp; files
        </button>
      )}
      {onOpenInvites !== undefined && (
        <button
          type="button"
          onClick={onOpenInvites}
          role="menuitem"
          className="mt-1 w-full rounded-md border-t border-zinc-200 dark:border-zinc-800 px-2 py-1.5 text-left text-sm text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100/70 dark:bg-zinc-800/70"
        >
          Invites
        </button>
      )}
      {canEditGroup === true && onEditGroup !== undefined && (
        <button
          type="button"
          role="menuitem"
          onClick={onEditGroup}
          className="mt-1 w-full rounded-md border-t border-zinc-200 dark:border-zinc-800 px-2 py-1.5 text-left text-sm text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100/70 dark:bg-zinc-800/70"
        >
          Edit group
        </button>
      )}
    </div>
  );
}
