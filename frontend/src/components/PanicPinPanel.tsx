import { useEffect, useState } from 'react';
import { clearPanicPin, hasPanicPin, setPanicPin } from '../lib/panic-pin';

// Item 15.3: arm/remove the local duress PIN (Settings → Privacy).
// The record never leaves this device — a salted PBKDF2 hash in
// localStorage, no server round-trip of any kind.
export function PanicPinPanel() {
  const [armed, setArmed] = useState(false);
  const [value, setValue] = useState('');
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    setArmed(hasPanicPin());
  }, []);

  const arm = async () => {
    try {
      await setPanicPin(value);
      setArmed(true);
      setValue('');
      setNote('Panic PIN armed on this device.');
    } catch {
      setNote('Panic PIN must be 4-6 digits.');
    }
  };

  const disarm = () => {
    clearPanicPin();
    setArmed(false);
    setNote('Panic PIN removed.');
  };

  return (
    <div className="mt-2 rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/30 dark:bg-zinc-800/30 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-zinc-800 dark:text-zinc-200">Panic PIN (this device)</span>
        <span className="text-xs text-zinc-500 dark:text-zinc-500">{armed ? 'Armed' : 'Off'}</span>
      </div>
      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-500">
        A second PIN, stored only on this device as a salted hash. Entering it on the sign-in screen
        instead of your password wipes this device's keys and history and leaves a fresh-install
        look — the server is never told.
      </p>
      {armed ? (
        <div className="mt-2 flex items-center gap-2">
          <input
            type="password"
            inputMode="numeric"
            maxLength={6}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="New 4-6 digits"
            aria-label="New panic PIN"
            className="min-w-0 flex-1 rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/50 dark:bg-zinc-800/50 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100 placeholder-zinc-500 focus:border-indigo-500/50 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void arm()}
            disabled={!/^\d{4,6}$/.test(value)}
            className="shrink-0 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Replace
          </button>
          <button
            type="button"
            onClick={disarm}
            className="shrink-0 rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 px-3 py-2 text-xs font-medium text-zinc-700 dark:text-zinc-300 transition-colors hover:bg-zinc-100/50 dark:hover:bg-zinc-800/50"
          >
            Remove
          </button>
        </div>
      ) : (
        <div className="mt-2 flex items-center gap-2">
          <input
            type="password"
            inputMode="numeric"
            maxLength={6}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="4-6 digits"
            aria-label="Panic PIN"
            className="min-w-0 flex-1 rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/50 dark:bg-zinc-800/50 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100 placeholder-zinc-500 focus:border-indigo-500/50 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void arm()}
            disabled={!/^\d{4,6}$/.test(value)}
            className="shrink-0 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Arm
          </button>
        </div>
      )}
      {note !== null && <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-500">{note}</p>}
    </div>
  );
}
