// ── Call control helpers (Item 13, decisions 5–6) ─────────────────────
// Device hot-swap and mute/camera toggles are local-only: `replaceTrack`
// on mesh senders, LiveKit device switching on SFU (in sfu-call.ts). The
// server never learns which microphone is in use.

export type InputDeviceKind = 'audio' | 'video';

export type InputDevice = {
  readonly kind: 'audioinput' | 'videoinput';
  readonly deviceId: string;
  readonly label: string;
};

export function labelForInputDevice(kind: 'audioinput' | 'videoinput', index: number): string {
  return kind === 'audioinput' ? `Microphone ${index + 1}` : `Camera ${index + 1}`;
}

// enumerateDevices only fills `label` after permission has been granted;
// before that we still show numbered entries so the picker is usable.
export async function listInputDevices(): Promise<readonly InputDevice[]> {
  if (typeof navigator === 'undefined' || navigator.mediaDevices === undefined) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  const counts: Record<string, number> = {};
  const out: InputDevice[] = [];
  for (const device of devices) {
    if (device.kind !== 'audioinput' && device.kind !== 'videoinput') continue;
    const index = counts[device.kind] ?? 0;
    counts[device.kind] = index + 1;
    out.push({
      kind: device.kind,
      deviceId: device.deviceId,
      label: device.label.length > 0 ? device.label : labelForInputDevice(device.kind, index),
    });
  }
  return out;
}

export function findSenderByKind(
  pc: RTCPeerConnection,
  kind: InputDeviceKind,
): RTCRtpSender | null {
  for (const sender of pc.getSenders()) {
    if (sender.track === null) continue;
    if (sender.track.kind === kind) return sender;
  }
  return null;
}

// Swaps the track on every live peer connection's sender of that kind.
// Returns how many senders were updated (0 = nobody to talk to yet).
export async function replaceKindTrackEverywhere(
  pcs: readonly RTCPeerConnection[],
  kind: InputDeviceKind,
  track: MediaStreamTrack | null,
): Promise<number> {
  let replaced = 0;
  for (const pc of pcs) {
    const sender = findSenderByKind(pc, kind);
    if (sender === null) continue;
    try {
      await sender.replaceTrack(track);
      replaced += 1;
    } catch {
      // Connection closed mid-swap; keep going for the rest.
    }
  }
  return replaced;
}

// Local mute/camera: `enabled = false` stops frames without renegotiation.
export function setStreamKindEnabled(
  stream: MediaStream | null,
  kind: InputDeviceKind,
  enabled: boolean,
): boolean {
  if (stream === null) return false;
  const tracks = kind === 'audio' ? stream.getAudioTracks() : stream.getVideoTracks();
  let touched = false;
  for (const track of tracks) {
    if (track.enabled !== enabled) {
      track.enabled = enabled;
      touched = true;
    }
  }
  return touched;
}

export function isStreamKindEnabled(stream: MediaStream | null, kind: InputDeviceKind): boolean {
  if (stream === null) return false;
  const tracks = kind === 'audio' ? stream.getAudioTracks() : stream.getVideoTracks();
  if (tracks.length === 0) return false;
  return tracks.some((track) => track.enabled);
}

// Acquires a fresh track for a chosen input device (exact match when a
// deviceId is given, platform default otherwise).
export async function acquireInputTrack(
  kind: InputDeviceKind,
  deviceId?: string,
): Promise<MediaStreamTrack> {
  const constraints: MediaTrackConstraints =
    deviceId !== undefined && deviceId.length > 0 ? { deviceId: { exact: deviceId } } : {};
  const stream = await navigator.mediaDevices.getUserMedia({
    [kind]: constraints,
  } as MediaStreamConstraints);
  const track = kind === 'audio' ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0];
  if (track === undefined) {
    for (const t of stream.getTracks()) t.stop();
    throw new Error('no track acquired');
  }
  // Stop any sibling tracks (video-only acquire never has an audio twin,
  // but be explicit so nothing lingers).
  for (const t of stream.getTracks()) {
    if (t !== track) t.stop();
  }
  return track;
}

// Swaps one track inside a live MediaStream (keeps the rendered <video>/
// <audio> element in sync) and returns the displaced track so the caller
// can stop it.
export function replaceStreamTrack(
  stream: MediaStream | null,
  kind: InputDeviceKind,
  next: MediaStreamTrack,
): MediaStreamTrack | null {
  if (stream === null) return null;
  const previous = kind === 'audio' ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0];
  if (previous === next) return null;
  if (previous !== undefined) stream.removeTrack(previous);
  stream.addTrack(next);
  return previous ?? null;
}

// Sends the device swap to every mesh peer's sender and swaps the local
// stream in one step, preserving mute state.
export async function swapInputDevice(params: {
  readonly pcs: readonly RTCPeerConnection[];
  readonly localStream: MediaStream | null;
  readonly kind: InputDeviceKind;
  readonly deviceId: string;
  readonly wasEnabled: boolean;
}): Promise<boolean> {
  let track: MediaStreamTrack;
  try {
    track = await acquireInputTrack(params.kind, params.deviceId);
  } catch {
    return false;
  }
  track.enabled = params.wasEnabled;
  const previous = replaceStreamTrack(params.localStream, params.kind, track);
  await replaceKindTrackEverywhere(params.pcs, params.kind, track);
  if (previous !== null) {
    try {
      previous.stop();
    } catch {}
  }
  return true;
}
