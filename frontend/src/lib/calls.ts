// ── WebRTC call helpers (Tier-8) ──────────────────────────────────────

export type CallHandlers = {
  readonly onIceCandidate: (candidate: RTCIceCandidate) => void;
  readonly onTrack: (stream: MediaStream) => void;
  readonly onConnectionStateChange: (state: RTCPeerConnectionState) => void;
  // Item 13: remote peer toggled screen share (mesh badge). Pure P2P —
  // the server never sees share state.
  readonly onShareState?: ((sharing: boolean) => void) | undefined;
  // Item 13: snapshot pushed on channel open so a late-joining receiver
  // learns the state that changed before it was listening.
  readonly shareState?: (() => boolean) | undefined;
};

export const SHARE_CHANNEL_LABEL = 'sk-share';

// One outgoing channel per peer connection; incoming channels (created by
// the remote) arrive through pc.ondatachannel and are matched by label.
const outgoingShareChannels = new WeakMap<RTCPeerConnection, RTCDataChannel>();

function decodeShareState(raw: string): boolean | null {
  try {
    const parsed = JSON.parse(raw) as { t?: unknown; v?: unknown };
    if (parsed.t !== 'share' || typeof parsed.v !== 'boolean') return null;
    return parsed.v;
  } catch {
    return null;
  }
}

function wireIncomingShareChannel(
  channel: RTCDataChannel,
  onState: ((sharing: boolean) => void) | undefined,
): void {
  if (onState === undefined) return;
  channel.addEventListener('message', (event: MessageEvent) => {
    const state = decodeShareState(String(event.data));
    if (state !== null) onState(state);
  });
}

// Sends the local share state to the peer; a channel that is not open yet
// simply drops the frame (the state is re-sent on `open` via shareState).
export function sendShareState(pc: RTCPeerConnection, sharing: boolean): void {
  const channel = outgoingShareChannels.get(pc);
  if (channel === undefined || channel.readyState !== 'open') return;
  try {
    channel.send(JSON.stringify({ t: 'share', v: sharing }));
  } catch {
    // Channel closed between the check and the send.
  }
}

export function createPeerConnection(handlers: CallHandlers): RTCPeerConnection {
  const pc = new RTCPeerConnection({
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
  });
  pc.onicecandidate = (event) => {
    if (event.candidate !== null) handlers.onIceCandidate(event.candidate);
  };
  pc.ontrack = (event) => {
    const stream = event.streams[0];
    if (stream !== undefined) handlers.onTrack(stream);
  };
  pc.onconnectionstatechange = () => {
    handlers.onConnectionStateChange(pc.connectionState);
  };
  // Item 13: the share-badge channel is created BEFORE the first offer so
  // the SDP carries the SCTP m-line from the start — no renegotiation, no
  // new server wire, zero server knowledge of share state.
  const channel = pc.createDataChannel(SHARE_CHANNEL_LABEL);
  outgoingShareChannels.set(pc, channel);
  channel.addEventListener('open', () => {
    if (handlers.shareState === undefined) return;
    sendShareState(pc, handlers.shareState());
  });
  pc.ondatachannel = (event) => {
    if (event.channel.label !== SHARE_CHANNEL_LABEL) return;
    wireIncomingShareChannel(event.channel, handlers.onShareState);
  };
  return pc;
}

// `audio` accepts constraints so 1:1 calls can carry the user's device and
// DSP choices; group calls keep passing `true`.
export async function getUserMedia(
  audio: boolean | MediaTrackConstraints = true,
  video = true,
): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({ audio, video });
}

export function addTracks(pc: RTCPeerConnection, stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    pc.addTrack(track, stream);
  }
}
