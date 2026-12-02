import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AUDIO_BITRATE_BPS,
  type AudioSettings,
  formatKeyCode,
  isDuplicateKeyBinding,
  resolveKeyCapture,
} from '../lib/audioSettings';

type KeyTarget = 'ptt' | 'ptm';

export type AudioDeviceOption = {
  readonly deviceId: string;
  readonly label: string;
};

export type AudioSettingsFormProps = {
  readonly settings: AudioSettings;
  readonly onChange: (patch: Partial<AudioSettings>) => void;
  readonly inputs: readonly AudioDeviceOption[];
  readonly outputs: readonly AudioDeviceOption[];
  // Which binding row is waiting for a key press; null when idle.
  readonly capturing: KeyTarget | null;
  readonly onCapture: (target: KeyTarget | null) => void;
  // Refused binding (the key already belongs to the other action).
  readonly conflict: string | null;
  readonly onRefreshDevices?: (() => void) | undefined;
  readonly onRequestLabels?: (() => void) | undefined;
};

const KEY_ROW_CLASS =
  'rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/50 dark:bg-zinc-800/50 px-3 py-1.5 text-xs font-medium text-zinc-800 dark:text-zinc-200 transition-colors hover:bg-zinc-200/50 dark:bg-zinc-700/50';

function DeviceSelect({
  id,
  label,
  value,
  options,
  fallbackLabel,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string | null;
  readonly options: readonly AudioDeviceOption[];
  readonly fallbackLabel: string;
  readonly onChange: (deviceId: string | null) => void;
}) {
  return (
    <div>
      <label className="mb-1 block text-sm text-zinc-600 dark:text-zinc-400" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value === '' ? null : event.target.value)}
        className="w-full rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/50 dark:bg-zinc-800/50 px-3 py-2 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
      >
        <option value="">System default</option>
        {options.map((option, index) => (
          <option key={option.deviceId} value={option.deviceId}>
            {option.label.length > 0 ? option.label : `${fallbackLabel} ${index + 1}`}
          </option>
        ))}
      </select>
    </div>
  );
}

function KeyBindingRow({
  label,
  description,
  keyCode,
  capturing,
  onCapture,
  onClear,
}: {
  readonly label: string;
  readonly description: string;
  readonly keyCode: string;
  readonly capturing: boolean;
  readonly onCapture: () => void;
  readonly onClear: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-sm text-zinc-800 dark:text-zinc-200">{label}</p>
        <p className="text-xs text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">{description}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={onCapture}
          aria-label={`${label} key: ${capturing ? 'press a key' : formatKeyCode(keyCode)}`}
          className={`${KEY_ROW_CLASS} ${capturing ? 'border-indigo-400/60 text-indigo-300' : ''}`}
        >
          {capturing ? 'Press a key…' : formatKeyCode(keyCode)}
        </button>
        <button
          type="button"
          onClick={onClear}
          disabled={keyCode.length === 0}
          className="text-xs text-zinc-500 dark:text-zinc-500 dark:text-zinc-500 transition-colors hover:text-zinc-700 dark:text-zinc-300 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Clear
        </button>
      </div>
    </div>
  );
}

// Presentational half of the panel: no browser APIs, so widget tests can
// render it through react-dom/server like the other forms in this app.
export function AudioSettingsForm({
  settings,
  onChange,
  inputs,
  outputs,
  capturing,
  onCapture,
  conflict,
  onRefreshDevices,
  onRequestLabels,
}: AudioSettingsFormProps) {
  const duplicate = isDuplicateKeyBinding(settings.pttKey, settings.ptmKey);

  return (
    <div className="space-y-5">
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
          Call quality
        </legend>
        <div className="space-y-2">
          {(['voice', 'music'] as const).map((bitrate) => (
            <label
              key={bitrate}
              className="flex cursor-pointer items-start gap-2 rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/30 dark:bg-zinc-800/30 px-3 py-2"
            >
              <input
                type="radio"
                name="audio-bitrate"
                value={bitrate}
                checked={settings.bitrate === bitrate}
                onChange={() => onChange({ bitrate })}
                className="mt-0.5 accent-indigo-500"
              />
              <span>
                <span className="block text-sm text-zinc-800 dark:text-zinc-200">
                  {bitrate === 'voice' ? 'Voice' : 'Music'}
                </span>
                <span className="block text-xs text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">
                  {bitrate === 'voice'
                    ? `Opus ${AUDIO_BITRATE_BPS.voice / 1000} kbps, mono — tuned for speech`
                    : `Opus ${AUDIO_BITRATE_BPS.music / 1000} kbps, stereo when the device allows`}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className="mb-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
          Audio processing
        </legend>
        <div className="space-y-2">
          {(
            [
              ['echoCancellation', 'Echo cancellation', 'Removes the speaker echo from your mic.'],
              ['noiseSuppression', 'Noise suppression', 'Dampens fans and background hum.'],
              ['autoGainControl', 'Automatic gain control', 'Keeps your level steady as you move.'],
            ] as const
          ).map(([field, label, description]) => (
            <label key={field} className="flex cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                checked={settings[field]}
                onChange={(event) => onChange({ [field]: event.target.checked })}
                className="mt-0.5 accent-indigo-500"
              />
              <span>
                <span className="block text-sm text-zinc-800 dark:text-zinc-200">{label}</span>
                <span className="block text-xs text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">
                  {description}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className="mb-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
          Devices
        </legend>
        <div className="space-y-3">
          <DeviceSelect
            id="audio-input-device"
            label="Microphone"
            value={settings.inputDeviceId}
            options={inputs}
            fallbackLabel="Microphone"
            onChange={(deviceId) => onChange({ inputDeviceId: deviceId })}
          />
          <DeviceSelect
            id="audio-output-device"
            label="Speaker"
            value={settings.outputDeviceId}
            options={outputs}
            fallbackLabel="Speaker"
            onChange={(deviceId) => onChange({ outputDeviceId: deviceId })}
          />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {onRefreshDevices !== undefined && (
            <button
              type="button"
              onClick={onRefreshDevices}
              className="text-xs text-zinc-600 dark:text-zinc-400 transition-colors hover:text-zinc-800 dark:text-zinc-200"
            >
              Refresh list
            </button>
          )}
          {onRequestLabels !== undefined && (
            <button
              type="button"
              onClick={onRequestLabels}
              className="text-xs text-zinc-600 dark:text-zinc-400 transition-colors hover:text-zinc-800 dark:text-zinc-200"
            >
              Allow device names
            </button>
          )}
        </div>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">
          Device names appear after the browser grants microphone access.
        </p>
      </fieldset>

      <fieldset>
        <legend className="mb-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
          Push to talk
        </legend>
        <div className="space-y-3">
          <KeyBindingRow
            label="Push to talk"
            description="Hold to open the mic, release to mute."
            keyCode={settings.pttKey}
            capturing={capturing === 'ptt'}
            onCapture={() => onCapture(capturing === 'ptt' ? null : 'ptt')}
            onClear={() => onChange({ pttKey: '' })}
          />
          <KeyBindingRow
            label="Push to mute"
            description="Hold to mute the mic, release to open it."
            keyCode={settings.ptmKey}
            capturing={capturing === 'ptm'}
            onCapture={() => onCapture(capturing === 'ptm' ? null : 'ptm')}
            onClear={() => onChange({ ptmKey: '' })}
          />
        </div>
        <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">
          Keys only work while this tab has focus — a browser limit. Leave both unbound to use the
          mic button only.
        </p>
        {conflict !== null && (
          <p role="alert" className="mt-2 text-xs text-amber-400">
            {conflict}
          </p>
        )}
        {duplicate && (
          <p role="alert" className="mt-2 text-xs text-amber-400">
            Push-to-talk and push-to-mute cannot share a key.
          </p>
        )}
      </fieldset>
    </div>
  );
}

type AudioSettingsPanelProps = {
  readonly isOpen: boolean;
  readonly settings: AudioSettings;
  readonly onChange: (patch: Partial<AudioSettings>) => void;
  readonly onClose: () => void;
};

function toOptions(
  devices: readonly MediaDeviceInfo[],
  fallbackLabel: string,
): AudioDeviceOption[] {
  return devices.map((device, index) => ({
    deviceId: device.deviceId,
    label: device.label.length > 0 ? device.label : `${fallbackLabel} ${index + 1}`,
  }));
}

export function AudioSettingsPanel({
  isOpen,
  settings,
  onChange,
  onClose,
}: AudioSettingsPanelProps) {
  const [inputs, setInputs] = useState<readonly AudioDeviceOption[]>([]);
  const [outputs, setOutputs] = useState<readonly AudioDeviceOption[]>([]);
  const [capturing, setCapturing] = useState<KeyTarget | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [testingMic, setTestingMic] = useState(false);
  const [testingSpeaker, setTestingSpeaker] = useState(false);

  const refreshDevices = useCallback(async () => {
    if (typeof navigator === 'undefined' || navigator.mediaDevices === undefined) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setInputs(
        toOptions(
          devices.filter((d) => d.kind === 'audioinput'),
          'Microphone',
        ),
      );
      setOutputs(
        toOptions(
          devices.filter((d) => d.kind === 'audiooutput'),
          'Speaker',
        ),
      );
    } catch {
      // Enumeration can fail without permission; the defaults stay usable.
    }
  }, []);

  // Labels are only populated once the page holds mic permission, so this is
  // an explicit action rather than something that fires on open.
  const requestLabels = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
    } catch {
      return;
    }
    await refreshDevices();
  }, [refreshDevices]);

  useEffect(() => {
    if (!isOpen) return;
    void refreshDevices();
    const onDeviceChange = () => void refreshDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange);
  }, [isOpen, refreshDevices]);

  // Key capture: capture phase plus stopPropagation keeps the live PTT
  // listener from seeing the key that is being bound.
  useEffect(() => {
    if (capturing === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const result = resolveKeyCapture(capturing, event.code, settings);
      if (result.kind === 'cancelled') {
        setCapturing(null);
        setConflict(null);
        return;
      }
      if (result.kind === 'conflict') {
        setConflict(result.message);
        setCapturing(null);
        return;
      }
      onChange(result.patch);
      setConflict(null);
      setCapturing(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [capturing, onChange, settings]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && capturing === null) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, capturing, onClose]);

  // Live mic level meter while the panel is open.
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    let ctx: AudioContext | null = null;
    let stream: MediaStream | null = null;
    let raf = 0;
    const run = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        ctx = new AudioContext();
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          if (cancelled) return;
          analyser.getByteFrequencyData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) sum += data[i] ?? 0;
          setMicLevel(Math.min(1, sum / (data.length * 128)));
          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      } catch {
        // No mic permission; meter stays at 0.
      }
    };
    void run();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      if (stream !== null) for (const t of stream.getTracks()) t.stop();
      if (ctx !== null) void ctx.close();
      setMicLevel(0);
    };
  }, [isOpen]);

  const testSpeaker = useCallback(async () => {
    setTestingSpeaker(true);
    try {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 440;
      gain.gain.value = 0.1;
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.5);
      await new Promise((resolve) => setTimeout(resolve, 600));
      await ctx.close();
    } catch {
      // Ignore.
    } finally {
      setTestingSpeaker(false);
    }
  }, []);

  const testMicrophone = useCallback(async () => {
    setTestingMic(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = new AudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const dest = ctx.createMediaStreamDestination();
      source.connect(dest);
      const recorder = new MediaRecorder(dest.stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      recorder.start();
      await new Promise((resolve) => setTimeout(resolve, 2000));
      recorder.stop();
      await new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
      });
      const blob = new Blob(chunks, { type: 'audio/webm' });
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      await audio.play();
      await new Promise<void>((resolve) => {
        audio.onended = () => resolve();
      });
      URL.revokeObjectURL(url);
      for (const t of stream.getTracks()) t.stop();
      await ctx.close();
    } catch {
      // Ignore.
    } finally {
      setTestingMic(false);
    }
  }, []);

  if (!isOpen) return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="audio-settings-title"
        className="glass flex max-h-[90vh] w-full max-w-lg flex-col rounded-2xl border border-zinc-300/50 dark:border-zinc-700/50"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-zinc-200/60 dark:border-zinc-800/60 px-6 py-4">
          <h2
            id="audio-settings-title"
            className="text-lg font-semibold text-zinc-900 dark:text-zinc-100"
          >
            Audio settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-sm text-zinc-600 dark:text-zinc-400 transition-colors hover:text-zinc-800 dark:text-zinc-200"
          >
            Close
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          <AudioSettingsForm
            settings={settings}
            onChange={onChange}
            inputs={inputs}
            outputs={outputs}
            capturing={capturing}
            onCapture={setCapturing}
            conflict={conflict}
            onRefreshDevices={() => void refreshDevices()}
            onRequestLabels={() => void requestLabels()}
          />
          <fieldset className="mt-5">
            <legend className="mb-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
              Test audio
            </legend>
            <div className="mb-3">
              <p className="mb-1 text-xs text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">
                Microphone level
              </p>
              <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                <div
                  className="h-full bg-emerald-500 transition-all"
                  style={{ width: `${Math.round(micLevel * 100)}%` }}
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void testMicrophone()}
                disabled={testingMic}
                className="rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/50 dark:bg-zinc-800/50 px-3 py-2 text-xs font-medium text-zinc-800 dark:text-zinc-200 transition-colors hover:bg-zinc-200/50 dark:bg-zinc-700/50 disabled:opacity-50"
              >
                {testingMic ? 'Recording…' : 'Test microphone'}
              </button>
              <button
                type="button"
                onClick={() => void testSpeaker()}
                disabled={testingSpeaker}
                className="rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/50 dark:bg-zinc-800/50 px-3 py-2 text-xs font-medium text-zinc-800 dark:text-zinc-200 transition-colors hover:bg-zinc-200/50 dark:bg-zinc-700/50 disabled:opacity-50"
              >
                {testingSpeaker ? 'Playing…' : 'Test speaker'}
              </button>
            </div>
            <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">
              Test microphone records 2 seconds and plays it back. Test speaker plays a 440 Hz tone.
            </p>
          </fieldset>
        </div>
      </div>
    </div>,
    document.body,
  );
}
