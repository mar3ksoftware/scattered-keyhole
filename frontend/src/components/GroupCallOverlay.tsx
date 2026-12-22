import { useEffect, useRef, useState } from 'react';
import { useChat } from '../context/ChatContext';
import { type InputDevice, listInputDevices } from '../lib/call-controls';
import type { GroupCallPeer, GroupCallPhase } from '../lib/group-calls';
import { canShareScreen } from '../lib/screen-share';
import type { CallTopology } from '../types';
import { CallChatPanel } from './CallChatPanel';

type GroupCallOverlayProps = {
  readonly groupName: string;
  readonly state: GroupCallPhase;
  readonly topology: CallTopology;
  readonly peers: readonly GroupCallPeer[];
  readonly localStream: MediaStream | null;
  readonly onLeave: () => void;
  readonly onInvite?: (() => void) | undefined;
};

type StreamVideoProps = {
  readonly stream: MediaStream;
  readonly muted: boolean;
};

function StreamVideo({ stream, muted }: StreamVideoProps) {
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
      aria-label={muted ? 'Your camera' : 'Remote camera'}
    />
  );
}

type PeerTileProps = {
  readonly peer: GroupCallPeer;
  readonly handRaised: boolean;
  readonly speaking: boolean;
};

function PeerTile({ peer, handRaised, speaking }: PeerTileProps) {
  return (
    <div className="relative aspect-video overflow-hidden rounded-xl border border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
      {peer.stream !== undefined ? (
        <StreamVideo stream={peer.stream} muted={false} />
      ) : (
        <div className="flex h-full w-full items-center justify-center">
          <span className="text-2xl font-semibold text-zinc-600">
            {peer.username.slice(0, 1).toUpperCase()}
          </span>
        </div>
      )}
      {speaking && (
        <span
          className="pointer-events-none absolute inset-0 animate-pulse rounded-xl ring-2 ring-emerald-500/90"
          aria-hidden="true"
        />
      )}
      <span className="absolute bottom-2 left-2 rounded bg-black/60 px-2 py-0.5 text-xs text-zinc-900 dark:text-zinc-100">
        {peer.username}
      </span>
      {peer.sharing === true && (
        <span className="absolute right-2 top-2 rounded bg-amber-500/90 px-1.5 py-0.5 text-[10px] font-medium text-black">
          Sharing
        </span>
      )}
      {handRaised && (
        <span
          className="absolute right-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-xs text-amber-300"
          aria-label={`${peer.username} raised hand`}
          title="Hand raised"
        >
          ✋
        </span>
      )}
    </div>
  );
}

type ControlButtonProps = {
  readonly active?: boolean | undefined;
  readonly danger?: boolean | undefined;
  readonly label: string;
  readonly onClick: () => void;
};

function ControlButton({ active, danger, label, onClick }: ControlButtonProps) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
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

// Full-body call surface, styled like the 1:1 call row's dark/emerald/rose
// language. Mesh peers carry a MediaStream; the SFU bridge exposes the same
// shape by wrapping each subscribed camera track in a MediaStream.
//
// Item 13: control bar (mute/camera/share/hand/chat), hand badges, the
// active-speaker ring, dedicated screen tiles, device pickers and a
// collapsible in-call chat side panel.
export function GroupCallOverlay({
  groupName,
  state,
  topology,
  peers,
  localStream,
  onLeave,
  onInvite,
}: GroupCallOverlayProps) {
  const {
    user,
    groupCallMuted,
    toggleGroupMute,
    groupCallCameraOff,
    toggleGroupCamera,
    groupCallSharing,
    toggleGroupShare,
    groupCallHands,
    toggleGroupHand,
    groupCallSpeakingUserId,
    groupCallLocalScreenStream,
    groupCallChat,
    sendGroupCallChat,
    setGroupInputDevice,
  } = useChat();
  const [chatOpen, setChatOpen] = useState(false);
  const [devices, setDevices] = useState<readonly InputDevice[]>([]);

  useEffect(() => {
    let cancelled = false;
    void listInputDevices().then((list) => {
      if (!cancelled) setDevices(list);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const participantCount = peers.length + 1;
  const noun = participantCount === 1 ? 'participant' : 'participants';
  const selfUserId = user?.userId ?? '';
  const selfHandRaised = groupCallHands[selfUserId] === true;
  const localPipStream = groupCallLocalScreenStream ?? localStream;

  return (
    <div className="absolute inset-0 z-30 flex bg-white dark:bg-zinc-950/95 backdrop-blur-sm">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-zinc-200/60 px-4 py-3 dark:border-zinc-800/60">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {groupName}
            </p>
            <p className="text-xs text-zinc-500 dark:text-zinc-500" aria-live="polite">
              {state === 'joining'
                ? 'Joining call…'
                : `In call · ${participantCount} ${noun} · ${topology === 'sfu' ? 'SFU' : 'Mesh'}`}
            </p>
          </div>
          {onInvite !== undefined && (
            <button
              type="button"
              data-key="invite-group-call"
              onClick={onInvite}
              className="shrink-0 rounded-lg bg-zinc-200/80 px-3 py-1.5 text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-300/80 dark:bg-zinc-700/80 dark:text-zinc-100 dark:hover:bg-zinc-600/80"
            >
              Invite
            </button>
          )}
          <button
            type="button"
            data-key="leave-group-call"
            onClick={onLeave}
            className="shrink-0 rounded-lg bg-rose-600/90 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-rose-500"
          >
            Leave call
          </button>
        </div>

        {topology === 'sfu' && (
          <p
            role="note"
            className="shrink-0 border-b border-amber-500/20 bg-amber-500/10 px-4 py-2 text-xs text-amber-200"
          >
            SFU room — this server forwards call media (less private than mesh).
          </p>
        )}

        <div className="flex min-h-0 flex-1">
          <div className="relative min-h-0 min-w-0 flex-1 overflow-y-auto p-4">
            {peers.length === 0 ? (
              <div className="flex h-full items-center justify-center">
                <p className="text-sm text-zinc-500 dark:text-zinc-500">
                  {state === 'joining' ? 'Joining…' : 'Waiting for participants…'}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {peers.map((peer) => (
                  <div key={peer.userId} className="contents">
                    <PeerTile
                      peer={peer}
                      handRaised={groupCallHands[peer.userId] === true}
                      speaking={groupCallSpeakingUserId === peer.userId}
                    />
                    {peer.screenStream !== null && peer.screenStream !== undefined && (
                      <div className="relative aspect-video overflow-hidden rounded-xl border border-amber-500/40 bg-zinc-950">
                        <StreamVideo stream={peer.screenStream} muted />
                        <span className="absolute bottom-2 left-2 rounded bg-black/70 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                          {peer.username} · screen
                        </span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="pointer-events-none absolute bottom-4 right-4 h-24 w-36 overflow-hidden rounded-lg border border-zinc-300/70 bg-zinc-50 shadow-lg dark:border-zinc-700/70 dark:bg-zinc-900 sm:h-28 sm:w-44">
              {localPipStream !== null ? (
                <StreamVideo stream={localPipStream} muted />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-xs text-zinc-500 dark:text-zinc-500">
                  Your camera
                </div>
              )}
              <span className="absolute bottom-1 left-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-zinc-800 dark:text-zinc-200">
                You
              </span>
              {selfHandRaised && (
                <span
                  className="absolute right-1 top-1 rounded bg-black/70 px-1 py-0.5 text-xs text-amber-300"
                  aria-label="Hand raised"
                >
                  ✋
                </span>
              )}
            </div>
          </div>

          {chatOpen && (
            <div className="w-72 shrink-0 border-l border-zinc-200/60 dark:border-zinc-800/60">
              <CallChatPanel
                messages={groupCallChat}
                onSend={sendGroupCallChat}
                onClose={() => setChatOpen(false)}
              />
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-zinc-200/60 px-4 py-2.5 dark:border-zinc-800/60">
          <ControlButton
            label={groupCallMuted ? 'Unmute' : 'Mute'}
            active={groupCallMuted}
            onClick={toggleGroupMute}
          />
          <ControlButton
            label={groupCallCameraOff ? 'Camera on' : 'Camera off'}
            active={groupCallCameraOff}
            onClick={toggleGroupCamera}
          />
          {canShareScreen() && (
            <ControlButton
              label={groupCallSharing ? 'Stop sharing' : 'Share screen'}
              active={groupCallSharing}
              onClick={() => void toggleGroupShare()}
            />
          )}
          <ControlButton
            label={selfHandRaised ? 'Hand raised' : 'Raise hand'}
            active={selfHandRaised}
            onClick={toggleGroupHand}
          />
          <ControlButton
            label="Chat"
            active={chatOpen}
            onClick={() => setChatOpen((value) => !value)}
          />
          <div className="ml-auto flex min-w-0 gap-2">
            <select
              aria-label="Microphone"
              className="min-w-0 max-w-36 rounded border border-zinc-300 bg-zinc-100/60 px-1.5 py-1 text-xs text-zinc-800 focus:outline-none dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-200"
              value=""
              onChange={(event) => {
                const deviceId = event.target.value;
                if (deviceId.length > 0) void setGroupInputDevice('audio', deviceId);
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
              disabled={groupCallSharing}
              className="min-w-0 max-w-36 rounded border border-zinc-300 bg-zinc-100/60 px-1.5 py-1 text-xs text-zinc-800 focus:outline-none disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-200"
              value=""
              onChange={(event) => {
                const deviceId = event.target.value;
                if (deviceId.length > 0) void setGroupInputDevice('video', deviceId);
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
      </div>
    </div>
  );
}
