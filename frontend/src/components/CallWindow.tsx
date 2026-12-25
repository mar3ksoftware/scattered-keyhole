import { useEffect, useRef, useState } from 'react';
import { useChat } from '../context/ChatContext';
import { type InputDevice, listInputDevices } from '../lib/call-controls';
import { canShareScreen } from '../lib/screen-share';
import { CallChatPanel } from './CallChatPanel';

type StreamVideoProps = {
  readonly stream: MediaStream;
  readonly muted: boolean;
  readonly label: string;
};

function StreamVideo({ stream, muted, label }: StreamVideoProps) {
  const ref = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const element = ref.current;
    if (element !== null) element.srcObject = stream;
    return () => {
      if (element !== null) element.srcObject = null;
    };
  }, [stream]);

  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted={muted}
      className="h-full w-full object-cover"
      aria-label={label}
    />
  );
}

type ControlButtonProps = {
  readonly active?: boolean | undefined;
  readonly danger?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly label: string;
  readonly onClick: () => void;
};

function ControlButton({ active, danger, disabled, label, onClick }: ControlButtonProps) {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        danger
          ? 'bg-rose-600/90 text-white hover:bg-rose-500'
          : active
            ? 'bg-emerald-600/85 text-white hover:bg-emerald-500'
            : 'bg-zinc-200/80 text-zinc-800 hover:bg-zinc-300/80 dark:bg-zinc-700/80 dark:text-zinc-100 dark:hover:bg-zinc-600/80'
      }`}
    >
      {label}
    </button>
  );
}

// Floating 1:1 call window (decision 8): remote video (camera or the
// peer's shared screen via replaceTrack), local PIP, control bar with
// device pickers and a collapsible in-call chat.
export function CallWindow() {
  const {
    callState,
    callPeer,
    callMuted,
    toggleCallMute,
    callRemoteStream,
    callLocalStream,
    callCameraOff,
    toggleCallCamera,
    callSharing,
    startCallShare,
    stopCallShare,
    callPeerSharing,
    callHand,
    toggleCallHand,
    callChat,
    sendCallChat,
    setCallInputDevice,
    endCall,
  } = useChat();
  const [chatOpen, setChatOpen] = useState(false);
  const [devices, setDevices] = useState<readonly InputDevice[]>([]);

  useEffect(() => {
    if (callState !== 'connected') return;
    let cancelled = false;
    void listInputDevices().then((list) => {
      if (!cancelled) setDevices(list);
    });
    return () => {
      cancelled = true;
    };
  }, [callState]);

  if (callState !== 'connected' || callPeer === null) return null;

  const shareLabel = callSharing ? 'Stop sharing' : 'Share screen';

  return (
    <div className="fixed bottom-4 right-4 z-40 flex w-80 max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-950 sm:w-96">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-200/60 px-3 py-2 dark:border-zinc-800/60">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {callPeer}
          </span>
          {callHand.peer && (
            <span
              className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-500"
              aria-label="Peer raised hand"
            >
              ✋
            </span>
          )}
          {callHand.self && (
            <span
              className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-500"
              aria-label="Hand raised"
            >
              ✋ You
            </span>
          )}
        </div>
        {callPeerSharing && (
          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-500">
            Sharing screen
          </span>
        )}
      </div>

      <div className="relative aspect-video shrink-0 bg-zinc-900">
        {callRemoteStream !== null ? (
          // Muted: the hidden <audio> element (ChatArea) owns playback so
          // the output-device setting keeps working — no double audio.
          <StreamVideo stream={callRemoteStream} muted label="Remote video" />
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            <span className="text-3xl font-semibold text-zinc-600">
              {callPeer.slice(0, 1).toUpperCase()}
            </span>
          </div>
        )}
        <div className="absolute bottom-2 right-2 h-16 w-24 overflow-hidden rounded-md border border-zinc-700/70 bg-zinc-900 shadow">
          {callLocalStream !== null ? (
            <StreamVideo stream={callLocalStream} muted label="Your camera" />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-[10px] text-zinc-500">
              Camera off
            </div>
          )}
        </div>
      </div>

      {chatOpen && (
        <div className="h-48 shrink-0 border-t border-zinc-200/60 dark:border-zinc-800/60">
          <CallChatPanel
            messages={callChat}
            onSend={sendCallChat}
            onClose={() => setChatOpen(false)}
          />
        </div>
      )}

      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-zinc-200/60 px-2.5 py-2 dark:border-zinc-800/60">
        <ControlButton
          label={callMuted ? 'Unmute' : 'Mute'}
          active={callMuted}
          onClick={toggleCallMute}
        />
        <ControlButton
          label={callCameraOff ? 'Camera on' : 'Camera off'}
          active={callCameraOff}
          onClick={toggleCallCamera}
        />
        {canShareScreen() && (
          <ControlButton
            label={shareLabel}
            active={callSharing}
            onClick={() => {
              if (callSharing) void stopCallShare();
              else void startCallShare();
            }}
          />
        )}
        <ControlButton
          label={callHand.self ? 'Hand raised' : 'Raise hand'}
          active={callHand.self}
          onClick={toggleCallHand}
        />
        <ControlButton label="Chat" active={chatOpen} onClick={() => setChatOpen((v) => !v)} />
        <ControlButton label="End" danger onClick={endCall} />
      </div>

      <div className="flex shrink-0 gap-2 border-t border-zinc-200/60 px-2.5 py-1.5 dark:border-zinc-800/60">
        <select
          aria-label="Microphone"
          className="min-w-0 flex-1 rounded border border-zinc-300 bg-zinc-100/60 px-1.5 py-1 text-xs text-zinc-800 focus:outline-none dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-200"
          value=""
          onChange={(event) => {
            const deviceId = event.target.value;
            if (deviceId.length > 0) void setCallInputDevice('audio', deviceId);
          }}
        >
          <option value="">Microphone…</option>
          {devices
            .filter((device) => device.kind === 'audioinput')
            .map((device) => (
              <option key={device.deviceId} value={device.deviceId}>
                {device.label}
              </option>
            ))}
        </select>
        <select
          aria-label="Camera"
          disabled={callSharing}
          className="min-w-0 flex-1 rounded border border-zinc-300 bg-zinc-100/60 px-1.5 py-1 text-xs text-zinc-800 focus:outline-none disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-200"
          value=""
          onChange={(event) => {
            const deviceId = event.target.value;
            if (deviceId.length > 0) void setCallInputDevice('video', deviceId);
          }}
        >
          <option value="">Camera…</option>
          {devices
            .filter((device) => device.kind === 'videoinput')
            .map((device) => (
              <option key={device.deviceId} value={device.deviceId}>
                {device.label}
              </option>
            ))}
        </select>
      </div>
    </div>
  );
}
