import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useChat } from '../context/ChatContext';
import { AudioSettingsForm } from './AudioSettingsPanel';
import { AvatarSettingsPanel } from './AvatarSettingsPanel';
import { DevicesPanelContainer } from './DevicesPanel';
import { PanicPinPanel } from './PanicPinPanel';

type Tab = 'account' | 'audio' | 'appearance' | 'privacy' | 'devices';

const TABS: readonly { readonly id: Tab; readonly label: string }[] = [
  { id: 'account', label: 'Account' },
  { id: 'audio', label: 'Audio' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'privacy', label: 'Privacy' },
  { id: 'devices', label: 'Devices' },
];

export type SettingsModalProps = {
  readonly isOpen: boolean;
  readonly onClose: () => void;
};

export function SettingsModal({ isOpen, onClose }: SettingsModalProps) {
  const {
    user,
    profiles,
    updateProfile,
    audioSettings,
    updateAudioSettings,
    notifMuted,
    setNotifMuted,
    privacyOnly,
    setPrivacyOnly,
    theme,
    setTheme,
    blocked,
    unblockUser,
    devicesController,
  } = useChat();
  const [tab, setTab] = useState<Tab>('account');
  const [search, setSearch] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [status, setStatus] = useState('');

  // Refresh the profile fields when the modal is open and state changed —
  // but do NOT touch the active tab here: a login/profile update landing
  // mid-flow (e.g. device:login_success after pairing approval) used to
  // bounce the user back to Account and unmount the Devices panel,
  // swallowing the "Device linked" confirmation.
  useEffect(() => {
    if (isOpen && user !== null) {
      const profile = profiles[user.username];
      setDisplayName(profile?.displayName ?? user.username);
      setStatus(profile?.status ?? '');
    }
  }, [isOpen, user, profiles]);

  // Tab + search reset belongs to the open transition only.
  useEffect(() => {
    if (isOpen) {
      setTab('account');
      setSearch('');
    }
  }, [isOpen]);

  const handleSaveProfile = useCallback(() => {
    if (user === null) return;
    updateProfile(displayName.trim() || user.username, status.trim());
    onClose();
  }, [user, displayName, status, updateProfile, onClose]);

  if (!isOpen) return null;

  const q = search.trim().toLowerCase();
  const matches = (label: string) => q.length === 0 || label.toLowerCase().includes(q);

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        className="glass flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl border border-zinc-300/50 dark:border-zinc-700/50"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-zinc-200/60 dark:border-zinc-800/60 px-6 py-4">
          <h2
            id="settings-title"
            className="text-lg font-semibold text-zinc-900 dark:text-zinc-100"
          >
            Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-sm text-zinc-600 dark:text-zinc-400 transition-colors hover:text-zinc-800 dark:text-zinc-200"
          >
            Close
          </button>
        </div>

        <div className="shrink-0 px-6 py-3 border-b border-zinc-200/60 dark:border-zinc-800/60">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search settings…"
            className="w-full rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/50 dark:bg-zinc-800/50 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 dark:text-zinc-500 dark:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
          />
        </div>

        <div className="flex min-h-0 flex-1">
          <nav className="w-36 shrink-0 border-r border-zinc-200/60 dark:border-zinc-800/60 p-2">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`w-full rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                  tab === t.id
                    ? 'bg-zinc-100/70 dark:bg-zinc-800/70 text-zinc-900 dark:text-zinc-100'
                    : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100/40 dark:bg-zinc-800/40 hover:text-zinc-800 dark:text-zinc-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </nav>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
            {tab === 'account' && matches('account') && (
              <div className="flex flex-col gap-4">
                <h3 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">Account</h3>
                <AvatarSettingsPanel />
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold text-zinc-500 dark:text-zinc-500 dark:text-zinc-500 uppercase tracking-wider">
                    Display name
                  </span>
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="bg-zinc-100/50 dark:bg-zinc-800/50 border border-zinc-300/50 dark:border-zinc-700/50 rounded-lg px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
                  />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold text-zinc-500 dark:text-zinc-500 dark:text-zinc-500 uppercase tracking-wider">
                    Status
                  </span>
                  <input
                    type="text"
                    value={status}
                    onChange={(e) => setStatus(e.target.value)}
                    className="bg-zinc-100/50 dark:bg-zinc-800/50 border border-zinc-300/50 dark:border-zinc-700/50 rounded-lg px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
                  />
                </label>
                {user !== null && (
                  <p className="text-xs text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">
                    Signed in as {user.username}
                  </p>
                )}
                <button
                  type="button"
                  onClick={handleSaveProfile}
                  className="self-start rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-indigo-500"
                >
                  Save profile
                </button>
              </div>
            )}

            {tab === 'audio' && matches('audio') && (
              <AudioSettingsForm
                settings={audioSettings}
                onChange={(patch) => updateAudioSettings(patch)}
                inputs={[]}
                outputs={[]}
                capturing={null}
                onCapture={() => {}}
                conflict={null}
              />
            )}

            {tab === 'appearance' && matches('appearance') && (
              <div className="flex flex-col gap-3 text-sm text-zinc-700 dark:text-zinc-300">
                <h3 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">
                  Appearance
                </h3>
                <div className="flex items-center justify-between rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/30 dark:bg-zinc-800/30 px-3 py-2">
                  <span className="text-sm text-zinc-800 dark:text-zinc-200">Theme</span>
                  <select
                    value={theme}
                    onChange={(e) => setTheme(e.target.value as 'dark' | 'light')}
                    className="rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/50 dark:bg-zinc-800/50 px-3 py-1.5 text-sm text-zinc-900 dark:text-zinc-100"
                  >
                    <option value="dark">Dark</option>
                    <option value="light">Light</option>
                  </select>
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-500">
                  Light mode inverts the color scheme. Some components may still appear dark until
                  fully converted.
                </p>
              </div>
            )}

            {tab === 'privacy' && matches('privacy') && (
              <div className="flex flex-col gap-3 text-sm text-zinc-700 dark:text-zinc-300">
                <h3 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">
                  Privacy & data
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">
                  Messages are end-to-end encrypted. The server never sees plaintext. Ephemeral
                  rooms leave no trace; persistent rooms store ciphertext only (opt-in,
                  host-controlled).
                </p>
                <p className="text-xs text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">
                  Disappearing messages, pinned messages, and group metadata are managed
                  per-conversation from the conversation settings menu.
                </p>
                <div className="mt-2 flex items-center justify-between rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/30 dark:bg-zinc-800/30 px-3 py-2">
                  <span className="text-sm text-zinc-800 dark:text-zinc-200">
                    Privacy mode (this device)
                  </span>
                  <input
                    type="checkbox"
                    checked={privacyOnly}
                    onChange={(e) => setPrivacyOnly(e.target.checked)}
                    className="accent-indigo-500"
                  />
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-500">
                  When on, conversations without a timer disappear after 24 hours - text, images,
                  voice notes and video clips included. You can still pick another timer per
                  conversation. Turn it off to keep messages by default.
                </p>
                <div className="mt-2 flex items-center justify-between rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/30 dark:bg-zinc-800/30 px-3 py-2">
                  <span className="text-sm text-zinc-800 dark:text-zinc-200">
                    Mute all notifications
                  </span>
                  <input
                    type="checkbox"
                    checked={notifMuted}
                    onChange={(e) => setNotifMuted(e.target.checked)}
                    className="accent-indigo-500"
                  />
                </div>
                {/* Item 12.4: device-local block list — never synced. */}
                <div className="mt-2 rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/30 dark:bg-zinc-800/30 px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm text-zinc-800 dark:text-zinc-200">
                      Blocked users (this device)
                    </span>
                    <span className="text-xs text-zinc-500 dark:text-zinc-500">
                      {blocked.length}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-500">
                    Stored only here — the server never learns who you block. Blocked senders are
                    dropped on arrival.
                  </p>
                  {blocked.length > 0 && (
                    <ul className="mt-2 flex flex-col gap-1">
                      {blocked.map((name) => (
                        <li key={name} className="flex items-center justify-between gap-2">
                          <span className="min-w-0 truncate text-sm text-zinc-700 dark:text-zinc-300">
                            {name}
                          </span>
                          <button
                            type="button"
                            onClick={() => unblockUser(name)}
                            className="shrink-0 text-xs text-indigo-500 transition-colors hover:text-indigo-400"
                          >
                            Unblock
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {/* Item 15.3: local duress PIN — armed here, consumed on
                    the sign-in screen; never leaves the device. */}
                <PanicPinPanel />
              </div>
            )}
            {tab === 'devices' && matches('devices') && (
              <DevicesPanelContainer controller={devicesController} />
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
