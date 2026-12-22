// ── LiveKit SFU bridge ─────────────────────────────────────────────────
// Kept in its own module so the mesh path (and the node test bundle) never
// pulls the browser-only LiveKit client into its graph. The group-call
// controller imports this dynamically when `group_call:sfu_credentials`
// arrives.
//
// Item 13 additions: SFrame E2EE (worker + shared-key provider, key
// material distributed pairwise by the controller over `group_call:key`),
// a dedicated screen-share stream per participant, active-speaker levels
// from LiveKit, and mic/camera/screen/device controls.

import {
  ExternalE2EEKeyProvider,
  type RemoteParticipant,
  Room,
  RoomEvent,
  Track,
} from 'livekit-client';
import E2eeWorker from 'livekit-client/e2ee-worker?worker';
import { buildSfuE2eeOptions } from './sfu-e2ee';
import { pickActiveSpeaker } from './speaker';

export type SfuPeer = {
  readonly userId: string;
  readonly username: string;
  readonly stream: MediaStream | null;
  // Item 13: dedicated screen tile (absent while the peer shares nothing).
  readonly screenStream: MediaStream | null;
};

export type SfuConnectParams = {
  readonly groupId: string;
  readonly url: string;
  readonly token: string;
  readonly onPeers: (peers: readonly SfuPeer[]) => void;
  readonly onDisconnected: () => void;
  // Loudest room speaker (LiveKit's own levels) or null when nobody talks.
  readonly onSpeaking?: ((userId: string | null) => void) | undefined;
};

export type SfuHandle = {
  readonly disconnect: () => Promise<void>;
  readonly localStream: () => MediaStream | null;
  readonly localScreenStream: () => MediaStream | null;
  readonly setMicrophone: (enabled: boolean) => Promise<void>;
  readonly setCamera: (enabled: boolean) => Promise<void>;
  readonly setScreenShare: (enabled: boolean) => Promise<void>;
  readonly switchDevice: (kind: 'audio' | 'video', deviceId: string) => Promise<boolean>;
  // Registers an SFrame key with the provider (every key received during
  // the call stays registered until disconnect wipes the room).
  readonly setKey: (key: Uint8Array) => Promise<void>;
};

// Camera + microphone (and screen-share audio) bundle into one MediaStream
// so the existing <video> tile plays remote audio as well as video.
function mainStreamOf(participant: RemoteParticipant): MediaStream | null {
  const tracks: MediaStreamTrack[] = [];
  for (const publication of participant.trackPublications.values()) {
    if (publication.source === Track.Source.ScreenShare) continue;
    const track = publication.track;
    if (track !== undefined) tracks.push(track.mediaStreamTrack);
  }
  if (tracks.length === 0) return null;
  return new MediaStream(tracks);
}

function screenStreamOf(participant: RemoteParticipant): MediaStream | null {
  const tracks: MediaStreamTrack[] = [];
  for (const publication of participant.trackPublications.values()) {
    if (publication.source !== Track.Source.ScreenShare) continue;
    const track = publication.track;
    if (track !== undefined) tracks.push(track.mediaStreamTrack);
  }
  if (tracks.length === 0) return null;
  return new MediaStream(tracks);
}

function snapshot(room: Room): readonly SfuPeer[] {
  return Array.from(room.remoteParticipants.values()).map((participant) => ({
    userId: participant.identity,
    username:
      participant.name !== undefined && participant.name.length > 0
        ? participant.name
        : participant.identity,
    stream: mainStreamOf(participant),
    screenStream: screenStreamOf(participant),
  }));
}

export async function connectSfuRoom(params: SfuConnectParams): Promise<SfuHandle> {
  // SFrame E2EE: client-side only — LiveKit's server never sees key
  // material (the controller fans keys out pairwise over our own relay).
  const keyProvider = new ExternalE2EEKeyProvider();
  const worker = new E2eeWorker();
  const room = new Room({ encryption: buildSfuE2eeOptions({ keyProvider, worker }) });
  const emitPeers = () => {
    params.onPeers(snapshot(room));
  };

  room.on(RoomEvent.ParticipantConnected, emitPeers);
  room.on(RoomEvent.ParticipantDisconnected, emitPeers);
  room.on(RoomEvent.TrackSubscribed, emitPeers);
  room.on(RoomEvent.TrackUnsubscribed, emitPeers);
  room.on(RoomEvent.Disconnected, params.onDisconnected);
  if (params.onSpeaking !== undefined) {
    const onSpeaking = params.onSpeaking;
    room.on(RoomEvent.ActiveSpeakersChanged, (participants) => {
      const levels: Record<string, number> = {};
      for (const participant of participants) levels[participant.identity] = participant.audioLevel;
      onSpeaking(pickActiveSpeaker(levels));
    });
  }

  await room.connect(params.url, params.token);
  // Flip the local participant to encrypted publishing BEFORE the first
  // tracks go up; a failure here degrades to unencrypted media (the frozen
  // banner already discloses that this server forwards call media).
  try {
    await room.setE2EEEnabled(true);
  } catch {
    // E2EE stack unavailable on this platform — banner-only fallback.
  }
  await room.localParticipant.setMicrophoneEnabled(true);
  await room.localParticipant.setCameraEnabled(true);
  emitPeers();

  const localStream = (): MediaStream | null => {
    const publication = room.localParticipant.getTrackPublication(Track.Source.Camera);
    const track = publication?.track;
    if (track === undefined) return null;
    return new MediaStream([track.mediaStreamTrack]);
  };

  const localScreenStream = (): MediaStream | null => {
    const publication = room.localParticipant.getTrackPublication(Track.Source.ScreenShare);
    const track = publication?.track;
    if (track === undefined) return null;
    return new MediaStream([track.mediaStreamTrack]);
  };

  return {
    disconnect: async () => {
      await room.disconnect();
    },
    localStream,
    localScreenStream,
    setMicrophone: async (enabled) => {
      await room.localParticipant.setTrackEnabled(Track.Source.Microphone, enabled);
    },
    setCamera: async (enabled) => {
      await room.localParticipant.setTrackEnabled(Track.Source.Camera, enabled);
    },
    setScreenShare: async (enabled) => {
      await room.localParticipant.setTrackEnabled(Track.Source.ScreenShare, enabled, {
        audio: false,
      });
      emitPeers();
    },
    switchDevice: async (kind, deviceId) => {
      const mediaKind = kind === 'audio' ? 'audioinput' : 'videoinput';
      try {
        return await room.switchActiveDevice(mediaKind, deviceId, true);
      } catch {
        return false;
      }
    },
    setKey: async (key) => {
      await keyProvider.setKey(
        key.buffer.slice(key.byteOffset, key.byteOffset + key.byteLength) as ArrayBuffer,
      );
    },
  };
}
