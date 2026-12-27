// ── Item 14: Settings → Devices (web) ──────────────────────────────────
// Presentational panel + a container that binds it to the DevicesController
// (socket view store, QR generation, backoff status polling). Web has no
// push bridge — there is deliberately no push toggle anywhere in here.

import QRCode from 'qrcode';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { getDeviceId } from '../lib/device-id';
import type { DevicesController, DevicesView } from '../lib/devices';
import { WEB_DEVICE_NAME } from '../lib/devices';

export function pairingUri(code: string): string {
  return `sk-keyhole:pair:${code}`;
}

export type DevicesPanelProps = {
  readonly view: DevicesView;
  readonly selfDeviceId: string;
  readonly now: number;
  readonly qrDataUrl: string | null;
  readonly codeInput: string;
  readonly copied: boolean;
  readonly onCodeInputChange: (value: string) => void;
  readonly onRefresh: () => void;
  readonly onStartLink: () => void;
  readonly onCancelPairing: () => void;
  readonly onApprove: () => void;
  readonly onDeny: () => void;
  readonly onPair: () => void;
  readonly onCopy: () => void;
  readonly onRevoke: (deviceId: string) => void;
};

const LINKED_TOAST = 'Device linked — your conversations are now available here.';

function deviceLabel(device: DevicesView['devices'][number], selfDeviceId: string): string {
  if (device.name.length > 0) return device.name;
  if (device.kind === 'self' && device.deviceId === selfDeviceId) return 'This device';
  return device.kind === 'linked' ? 'Linked device' : 'This device';
}

export function DevicesPanel(props: DevicesPanelProps) {
  const { view, selfDeviceId, now, qrDataUrl, codeInput, copied } = props;
  const pairing = view.pairing;
  const linking = view.linking;

  return (
    <div className="flex flex-col gap-4 text-sm text-zinc-700 dark:text-zinc-300">
      <h3 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">Devices</h3>
      <p className="text-xs text-zinc-500 dark:text-zinc-500">
        Devices signed in to your account. Linked devices share your end-to-end encrypted identity —
        the server only ever sees public keys and short-lived pairing codes.
      </p>

      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
          Signed-in devices
        </span>
        <button
          type="button"
          onClick={props.onRefresh}
          className="text-xs text-indigo-500 transition-colors hover:text-indigo-400"
        >
          Refresh
        </button>
      </div>

      <ul className="flex flex-col gap-2">
        {view.devices.map((device) => {
          const expired = device.expiresAt !== null && device.expiresAt < now;
          return (
            <li
              key={device.deviceId}
              className="flex items-center justify-between gap-2 rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/30 dark:bg-zinc-800/30 px-3 py-2"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-sm text-zinc-800 dark:text-zinc-200">
                    {deviceLabel(device, selfDeviceId)}
                  </span>
                  {device.kind === 'self' && device.deviceId === selfDeviceId && (
                    <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-500">
                      This device
                    </span>
                  )}
                  {device.kind === 'linked' && (
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-600 dark:text-emerald-400">
                      Linked device
                    </span>
                  )}
                  {device.revoked && (
                    <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-red-500">
                      Revoked
                    </span>
                  )}
                  {expired && (
                    <span className="rounded bg-zinc-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-500">
                      Expired
                    </span>
                  )}
                </div>
                <div className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-500">
                  {device.deviceId} · last seen {new Date(device.lastSeenAt).toLocaleString()}
                  {device.expiresAt !== null &&
                    ` · expires ${new Date(device.expiresAt).toLocaleString()}`}
                </div>
              </div>
              {!device.revoked && (
                <button
                  type="button"
                  onClick={() => props.onRevoke(device.deviceId)}
                  className="shrink-0 rounded-lg border border-red-500/40 px-2.5 py-1 text-xs font-medium text-red-500 transition-colors hover:bg-red-500/10"
                >
                  Revoke
                </button>
              )}
            </li>
          );
        })}
        {view.devices.length === 0 && (
          <li className="text-xs text-zinc-500 dark:text-zinc-500">No devices listed yet.</li>
        )}
      </ul>

      {/* ── primary role: link another device ── */}
      <div className="rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/30 dark:bg-zinc-800/30 px-3 py-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm text-zinc-800 dark:text-zinc-200">Link a device</span>
          {pairing === null ? (
            <button
              type="button"
              onClick={props.onStartLink}
              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500"
            >
              Link a device
            </button>
          ) : (
            <button
              type="button"
              onClick={props.onCancelPairing}
              className="text-xs text-zinc-500 transition-colors hover:text-zinc-700 dark:hover:text-zinc-300"
            >
              Cancel
            </button>
          )}
        </div>
        {pairing !== null && (
          <div className="mt-3 flex flex-col items-center gap-2">
            {qrDataUrl !== null ? (
              <img
                src={qrDataUrl}
                alt={`Pairing QR for code ${pairing.code}`}
                width={160}
                height={160}
                className="rounded-lg bg-white p-1"
              />
            ) : (
              <div className="h-[160px] w-[160px] rounded-lg bg-zinc-200/60 dark:bg-zinc-700/40" />
            )}
            <code className="rounded bg-zinc-200/60 dark:bg-zinc-700/50 px-3 py-1.5 font-mono text-base tracking-widest text-zinc-900 dark:text-zinc-100">
              {pairing.code}
            </code>
            <button
              type="button"
              onClick={props.onCopy}
              className="text-xs text-indigo-500 transition-colors hover:text-indigo-400"
            >
              {copied ? 'Copied!' : 'Copy pairing link'}
            </button>
            {pairing.deviceName === null ? (
              <p className="text-xs text-zinc-500 dark:text-zinc-500">
                Open Scattered Keyhole on the other device and enter this code.
              </p>
            ) : (
              <div className="mt-1 flex flex-col items-center gap-2">
                <p className="text-xs text-zinc-700 dark:text-zinc-300">
                  <span className="font-semibold">{pairing.deviceName}</span> wants to link to your
                  account. Its conversations will be readable on that device.
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={props.onApprove}
                    className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={props.onDeny}
                    className="rounded-lg border border-zinc-400/60 dark:border-zinc-600/60 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 transition-colors hover:bg-zinc-200/40 dark:hover:bg-zinc-700/40"
                  >
                    Deny
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── secondary role: enter a code from the other device ── */}
      <div className="rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/30 dark:bg-zinc-800/30 px-3 py-3">
        <span className="text-sm text-zinc-800 dark:text-zinc-200">Enter pairing code</span>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-500">
          Paste the code shown on your other device to link this one.
        </p>
        <div className="mt-2 flex gap-2">
          <input
            type="text"
            value={codeInput}
            onChange={(event) => props.onCodeInputChange(event.target.value)}
            placeholder="XXXXXXXX"
            aria-label="Pairing code"
            className="min-w-0 flex-1 rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/50 dark:bg-zinc-800/50 px-3 py-1.5 font-mono text-sm uppercase tracking-widest text-zinc-900 dark:text-zinc-100 placeholder:tracking-normal focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
          />
          <button
            type="button"
            onClick={props.onPair}
            disabled={linking !== null || codeInput.trim().length === 0}
            className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Pair
          </button>
        </div>
        {linking !== null && (
          <p
            className={`mt-2 text-xs ${
              linking.phase === 'linked'
                ? 'text-emerald-600 dark:text-emerald-400'
                : linking.phase === 'error' ||
                    linking.phase === 'denied' ||
                    linking.phase === 'expired'
                  ? 'text-red-500'
                  : 'text-zinc-500 dark:text-zinc-500'
            }`}
            role="status"
          >
            {linking.phase === 'waiting' && 'Waiting for approval on your other device…'}
            {linking.phase === 'linked' && LINKED_TOAST}
            {linking.phase === 'denied' && 'Pairing was denied on the other device.'}
            {linking.phase === 'expired' && 'Pairing code expired. Try again.'}
            {linking.phase === 'error' && linking.message}
          </p>
        )}
      </div>
    </div>
  );
}

export type DevicesPanelContainerProps = {
  readonly controller: DevicesController;
};

export function DevicesPanelContainer({ controller }: DevicesPanelContainerProps) {
  const view = useSyncExternalStore(controller.subscribe, controller.getView, controller.getView);
  const [codeInput, setCodeInput] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const pairingCode = view.pairing?.code ?? null;

  // Regenerate the QR whenever a fresh pairing session appears.
  useEffect(() => {
    if (pairingCode === null) {
      setQrDataUrl(null);
      return;
    }
    let alive = true;
    void QRCode.toDataURL(pairingUri(pairingCode), {
      margin: 1,
      width: 240,
      errorCorrectionLevel: 'M',
    }).then(
      (url) => {
        if (alive) setQrDataUrl(url);
      },
      () => {
        if (alive) setQrDataUrl(null);
      },
    );
    return () => {
      alive = false;
    };
  }, [pairingCode]);

  // Status polling while the secondary waits for approval. The server's
  // pre-login limiter is 10/min/IP, so: a short burst, then a slow tick.
  const linkingPhase = view.linking?.phase ?? null;
  useEffect(() => {
    if (linkingPhase !== 'waiting') return;
    let alive = true;
    let polls = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      if (!alive) return;
      controller.pollStatus();
      polls += 1;
      timer = setTimeout(tick, polls <= 5 ? 1200 : 6500);
    };
    timer = setTimeout(tick, 600);
    return () => {
      alive = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [linkingPhase, controller]);

  // Fresh list every time the tab opens.
  useEffect(() => {
    controller.refresh();
  }, [controller]);

  // Keep "expires at" honest without re-rendering the whole app.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const onCopy = useCallback(() => {
    if (pairingCode === null) return;
    const uri = pairingUri(pairingCode);
    void navigator.clipboard?.writeText(uri).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      },
      () => {},
    );
  }, [pairingCode]);

  const onStartLink = useCallback(() => {
    void controller.startLink(WEB_DEVICE_NAME);
  }, [controller]);

  const onApprove = useCallback(() => {
    void controller.approve();
  }, [controller]);

  const onPair = useCallback(() => {
    const code = codeInput.trim();
    if (code.length === 0) return;
    setCodeInput('');
    void controller.enterCode(code, WEB_DEVICE_NAME);
  }, [codeInput, controller]);

  const onRevoke = useCallback(
    (deviceId: string) => {
      if (window.confirm('Revoke this device? It will be signed out immediately.')) {
        controller.revoke(deviceId);
      }
    },
    [controller],
  );

  return (
    <DevicesPanel
      view={view}
      selfDeviceId={getDeviceId()}
      now={now}
      qrDataUrl={qrDataUrl}
      codeInput={codeInput}
      copied={copied}
      onCodeInputChange={setCodeInput}
      onRefresh={() => controller.refresh()}
      onStartLink={onStartLink}
      onCancelPairing={() => controller.cancelPairing()}
      onApprove={onApprove}
      onDeny={() => controller.deny()}
      onPair={onPair}
      onCopy={onCopy}
      onRevoke={onRevoke}
    />
  );
}
