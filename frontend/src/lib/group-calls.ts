// ── Group call controller ───────────────────────────────────────────────
// The mesh signaling rules live here so they stay testable without a React
// tree or a live socket. The 1:1 call path in ChatContext is untouched.
//
// Glare rule (frozen contract): existing participants ALWAYS offer to a
// joiner; the joiner ALWAYS answers. A joiner learns the existing peers from
// `group_call:roster`, while existing participants learn about joiners from
// `group_call:joined`.
//
// Item 13: raise-hand state, mute/camera/share controls, device hot-swap,
// active-speaker tracking, the P2P share badge, and SFU SFrame key
// coordination all live here — all client-side, nothing new on the wire
// except the already-relayed hand/key events.

import type {
  CallTopology,
  GroupCallAnswerRelay,
  GroupCallHandRelay,
  GroupCallHandStatePayload,
  GroupCallIceRelay,
  GroupCallJoinedPayload,
  GroupCallKeyRelay,
  GroupCallLeftPayload,
  GroupCallOfferRelay,
  GroupCallRosterPayload,
  SfuCredentialsPayload,
} from '../types';
import { EVENTS } from '../types';
import type { CallChatCrypto } from './call-chat';
import { type InputDeviceKind, setStreamKindEnabled, swapInputDevice } from './call-controls';
import { EMPTY_HANDS, type HandState, handsFromSnapshot } from './call-hand';
import type { CallHandlers } from './calls';
import { getUserMedia, sendShareState } from './calls';
import { createMeshShareController, type MeshShareController } from './screen-share';
import type { SfuHandle, SfuPeer } from './sfu-call';
import {
  decideSfuKeyAction,
  decodeSfuKeyEnvelope,
  encodeSfuKeyEnvelope,
  type SfuKeyState,
  shouldAdoptSfuKey,
} from './sfu-e2ee';
import { pickActiveSpeaker, type SpeakerWatch, watchSpeakerLevel } from './speaker';

export type GroupCallPhase = 'idle' | 'joining' | 'active';

export type GroupCallPeer = {
  readonly userId: string;
  readonly username: string;
  readonly pc?: RTCPeerConnection;
  readonly stream?: MediaStream;
  // Item 13: dedicated screen tile (SFU) + P2P share badge (mesh).
  readonly screenStream?: MediaStream | null;
  readonly sharing?: boolean;
};

export type GroupCallSnapshot = {
  readonly state: GroupCallPhase;
  readonly groupId: string | null;
  readonly topology: CallTopology;
  readonly peers: readonly GroupCallPeer[];
  readonly localStream: MediaStream | null;
  // ── Item 13 ──
  readonly hands: HandState;
  readonly muted: boolean;
  readonly cameraOff: boolean;
  readonly localSharing: boolean;
  readonly localScreenStream: MediaStream | null;
  readonly speakingUserId: string | null;
};

export type GroupCallControllerDeps = {
  readonly selfUserId: string;
  // Item 13: username for SFU key-envelope addressing (fan-out targets are
  // usernames, matching every other pairwise ciphertext on the wire).
  readonly selfUsername: string;
  // Item 13: E2EE session for SFU key envelopes; undefined disables key
  // coordination (banner-only fallback per platform).
  readonly e2ee?: CallChatCrypto | undefined;
  readonly emit: (event: string, payload: unknown) => void;
  readonly createPeerConnection: (handlers: CallHandlers) => RTCPeerConnection;
  readonly getUserMedia: () => Promise<MediaStream>;
  readonly addTracks: (pc: RTCPeerConnection, stream: MediaStream) => void;
  readonly onChange: (snapshot: GroupCallSnapshot) => void;
  readonly onError: (message: string) => void;
};

export type GroupCallController = {
  readonly join: (groupId: string, topology: CallTopology) => void;
  readonly roster: (payload: GroupCallRosterPayload) => void;
  readonly joined: (payload: GroupCallJoinedPayload) => Promise<void>;
  readonly offer: (payload: GroupCallOfferRelay) => Promise<void>;
  readonly answer: (payload: GroupCallAnswerRelay) => Promise<void>;
  readonly ice: (payload: GroupCallIceRelay) => Promise<void>;
  readonly left: (payload: GroupCallLeftPayload) => void;
  readonly sfuCredentials: (payload: SfuCredentialsPayload) => Promise<void>;
  // ── Item 13 ──
  readonly hand: (payload: GroupCallHandRelay) => void;
  readonly handState: (payload: GroupCallHandStatePayload) => void;
  readonly setHand: (raised: boolean) => void;
  readonly setMuted: (muted: boolean) => void;
  readonly setCameraOff: (off: boolean) => void;
  readonly toggleMute: () => boolean;
  readonly toggleCamera: () => boolean;
  readonly startShare: () => Promise<boolean>;
  readonly stopShare: () => Promise<void>;
  readonly setInputDevice: (kind: InputDeviceKind, deviceId: string) => Promise<boolean>;
  readonly sfuKey: (payload: GroupCallKeyRelay) => Promise<void>;
  readonly leave: () => void;
  // A rejected join (membership, topology, rate limit, SFU not
  // configured) surfaces only as a generic server error — abort the
  // pending join instead of sticking on "Joining call…".
  readonly serverError: () => void;
  readonly dispose: () => void;
};

type PeerEntry = {
  userId: string;
  username: string;
  pc: RTCPeerConnection | null;
  stream: MediaStream | null;
  screenStream: MediaStream | null;
  sharing: boolean;
};

const EMPTY: GroupCallSnapshot = {
  state: 'idle',
  groupId: null,
  topology: 'mesh',
  peers: [],
  localStream: null,
  hands: EMPTY_HANDS,
  muted: false,
  cameraOff: false,
  localSharing: false,
  localScreenStream: null,
  speakingUserId: null,
};

// Debounce so simultaneous join/leave bursts settle before the key rule
// evaluates membership (see sfu-e2ee.ts).
const SFU_KEY_SYNC_DELAY_MS = 400;

function stopTracks(stream: MediaStream | null): void {
  if (stream === null) return;
  for (const track of stream.getTracks()) track.stop();
}

export function createGroupCallController(deps: GroupCallControllerDeps): GroupCallController {
  const peers = new Map<string, PeerEntry>();
  const pendingIce = new Map<string, RTCIceCandidateInit[]>();
  // Peers that announced themselves while our roster was still in flight.
  // They are absent from that snapshot, so we offer to them on activation.
  const lateJoiners = new Set<string>();
  const speakerWatches = new Map<string, SpeakerWatch>();
  const speakerLevels = new Map<string, number>();
  let phase: GroupCallPhase = 'idle';
  let groupId: string | null = null;
  let topology: CallTopology = 'mesh';
  let localStream: MediaStream | null = null;
  let mediaPromise: Promise<MediaStream | null> | null = null;
  let sfuHandle: SfuHandle | null = null;
  let disposed = false;
  // ── Item 13 state ──
  let hands: HandState = EMPTY_HANDS;
  let muted = false;
  let cameraOff = false;
  let speakingUserId: string | null = null;
  let localScreenStream: MediaStream | null = null;
  let sfuKeyState: SfuKeyState | null = null;
  let sfuKeyTimer: ReturnType<typeof setTimeout> | null = null;

  const snapshot = (): GroupCallSnapshot => ({
    state: phase,
    groupId,
    topology,
    peers: Array.from(peers.values()).map((entry) => ({
      userId: entry.userId,
      username: entry.username,
      ...(entry.pc !== null ? { pc: entry.pc } : {}),
      ...(entry.stream !== null ? { stream: entry.stream } : {}),
      screenStream: entry.screenStream,
      sharing: entry.sharing,
    })),
    localStream,
    hands,
    muted,
    cameraOff,
    localSharing: topology === 'sfu' ? localScreenStream !== null : shareController.sharing,
    localScreenStream,
    speakingUserId,
  });

  const notify = (): void => {
    if (!disposed) deps.onChange(snapshot());
  };

  const closePeer = (userId: string): void => {
    const entry = peers.get(userId);
    speakerWatches.get(userId)?.stop();
    speakerWatches.delete(userId);
    speakerLevels.delete(userId);
    if (speakingUserId === userId) speakingUserId = pickActiveSpeaker(speakerLevels);
    if (entry === undefined) return;
    entry.pc?.close();
    peers.delete(userId);
    pendingIce.delete(userId);
    lateJoiners.delete(userId);
  };

  const recomputeSpeaking = (): void => {
    const next = pickActiveSpeaker(speakerLevels);
    if (next === speakingUserId) return;
    speakingUserId = next;
    notify();
  };

  const attachSpeakerWatch = (userId: string, stream: MediaStream): void => {
    if (speakerWatches.has(userId)) return;
    const watch = watchSpeakerLevel(stream, (level) => {
      if (disposed || !peers.has(userId)) return;
      const previous = speakerLevels.get(userId) ?? 0;
      if (Math.abs(previous - level) < 0.02) return;
      speakerLevels.set(userId, level);
      recomputeSpeaking();
    });
    if (watch !== null) speakerWatches.set(userId, watch);
  };

  const clearResources = (): void => {
    for (const entry of peers.values()) entry.pc?.close();
    peers.clear();
    pendingIce.clear();
    lateJoiners.clear();
    for (const watch of speakerWatches.values()) watch.stop();
    speakerWatches.clear();
    speakerLevels.clear();
    speakingUserId = null;
    stopTracks(localStream);
    localStream = null;
    mediaPromise = null;
    shareController.abort();
    hands = EMPTY_HANDS;
    muted = false;
    cameraOff = false;
    localScreenStream = null;
    sfuKeyState = null;
    if (sfuKeyTimer !== null) {
      clearTimeout(sfuKeyTimer);
      sfuKeyTimer = null;
    }
    if (sfuHandle !== null) {
      const handle = sfuHandle;
      sfuHandle = null;
      void handle.disconnect();
    }
  };

  const reset = (): void => {
    clearResources();
    phase = 'idle';
    groupId = null;
    topology = 'mesh';
    notify();
  };

  const ensureLocalStream = (): Promise<MediaStream | null> => {
    if (localStream !== null) return Promise.resolve(localStream);
    if (mediaPromise !== null) return mediaPromise;
    mediaPromise = deps.getUserMedia().then(
      (stream) => {
        if (phase === 'idle' || disposed) {
          stopTracks(stream);
          return null;
        }
        // Apply any control state the user set before media existed.
        setStreamKindEnabled(stream, 'audio', !muted);
        setStreamKindEnabled(stream, 'video', !cameraOff);
        localStream = stream;
        notify();
        return stream;
      },
      () => {
        mediaPromise = null;
        deps.onError('Could not access camera or microphone.');
        return null;
      },
    );
    return mediaPromise;
  };

  const flushIce = async (userId: string, pc: RTCPeerConnection): Promise<void> => {
    const queued = pendingIce.get(userId);
    if (queued === undefined) return;
    pendingIce.delete(userId);
    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(candidate);
      } catch {}
    }
  };

  const localSharingNow = (): boolean =>
    topology === 'sfu' ? localScreenStream !== null : shareController.sharing;

  // Pushes our share state to every mesh peer over the P2P data channel
  // (called on toggles; each channel also re-sends on open via shareState).
  const broadcastShareState = (): void => {
    if (topology !== 'mesh') return;
    for (const entry of peers.values()) {
      if (entry.pc !== null) sendShareState(entry.pc, localSharingNow());
    }
  };

  const createPc = (entry: PeerEntry): RTCPeerConnection => {
    const pc = deps.createPeerConnection({
      onIceCandidate: (candidate) => {
        if (groupId === null) return;
        deps.emit(EVENTS.CLIENT.GROUP_CALL_ICE, {
          groupId,
          // The server resolves `to` with getUserByUsername, so the wire value
          // must be the username rather than the opaque userId.
          to: entry.username,
          candidate: JSON.stringify(candidate),
        });
      },
      onTrack: (stream) => {
        const current = peers.get(entry.userId);
        if (current === undefined || current.pc !== pc) return;
        current.stream = stream;
        attachSpeakerWatch(entry.userId, stream);
        notify();
      },
      onConnectionStateChange: (state) => {
        if (state !== 'failed' && state !== 'closed') return;
        const current = peers.get(entry.userId);
        if (current === undefined || current.pc !== pc) return;
        current.pc = null;
        current.stream = null;
        current.sharing = false;
        try {
          pc.close();
        } catch {}
        notify();
      },
      onShareState: (sharing) => {
        const current = peers.get(entry.userId);
        if (current === undefined || current.pc !== pc) return;
        if (current.sharing === sharing) return;
        current.sharing = sharing;
        notify();
      },
      shareState: () => localSharingNow(),
    });
    return pc;
  };

  const offerTo = async (entry: PeerEntry): Promise<void> => {
    const stream = await ensureLocalStream();
    if (stream === null || phase !== 'active' || groupId === null) return;
    if (entry.pc !== null || !peers.has(entry.userId)) return;

    const pc = createPc(entry);
    entry.pc = pc;
    deps.addTracks(pc, stream);
    notify();
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      deps.emit(EVENTS.CLIENT.GROUP_CALL_OFFER, {
        groupId,
        to: entry.username,
        sdp: offer.sdp ?? '',
      });
    } catch {
      closePeer(entry.userId);
      notify();
    }
  };

  const join = (nextGroupId: string, nextTopology: CallTopology): void => {
    if (phase !== 'idle') return;
    clearResources();
    groupId = nextGroupId;
    topology = nextTopology;
    phase = 'joining';
    notify();
    if (topology === 'sfu') {
      deps.emit(EVENTS.CLIENT.GROUP_CALL_SFU_TOKEN, { groupId });
    } else {
      deps.emit(EVENTS.CLIENT.GROUP_CALL_JOIN, { groupId });
    }
  };

  const roster = (payload: GroupCallRosterPayload): void => {
    if (groupId === null || payload.groupId !== groupId) return;

    const next = new Map<string, PeerEntry>();
    for (const peer of payload.peers) {
      if (peer.userId === deps.selfUserId) continue;
      const existing = peers.get(peer.userId);
      next.set(
        peer.userId,
        existing ?? {
          userId: peer.userId,
          username: peer.username,
          pc: null,
          stream: null,
          screenStream: null,
          sharing: false,
        },
      );
    }
    // Peers that joined while this roster was in flight are not part of the
    // snapshot; keep them so the offer pass below reaches them.
    const pendingOffers = Array.from(lateJoiners);
    lateJoiners.clear();
    for (const userId of pendingOffers) {
      const existing = peers.get(userId);
      if (existing !== undefined) next.set(userId, existing);
    }
    for (const userId of peers.keys()) {
      if (!next.has(userId)) closePeer(userId);
    }
    peers.clear();
    for (const [userId, entry] of next) peers.set(userId, entry);
    // Roster is a full snapshot of the room, hand state included.
    hands = handsFromSnapshot(payload.hands);

    phase = 'active';
    notify();
    // The roster means the server accepted the join. Existing participants
    // need a local stream before they can offer to anyone.
    if (topology === 'mesh') {
      void ensureLocalStream();
      // Two clients can join inside one round trip: the later joiner is absent
      // from this snapshot, so offer to them now that we are active.
      for (const userId of pendingOffers) {
        const entry = peers.get(userId);
        if (entry !== undefined) void offerTo(entry);
      }
    }
  };

  const joined = async (payload: GroupCallJoinedPayload): Promise<void> => {
    if (payload.from === deps.selfUserId) return;
    if (groupId === null) {
      // Not in a call yet: keep a lightweight indicator only.
      groupId = payload.groupId;
      topology = 'mesh';
    }
    if (payload.groupId !== groupId) return;

    let entry = peers.get(payload.from);
    if (entry === undefined) {
      entry = {
        userId: payload.from,
        username: payload.fromUsername,
        pc: null,
        stream: null,
        screenStream: null,
        sharing: false,
      };
      peers.set(payload.from, entry);
      notify();
    }

    // Only an existing participant in an active mesh call offers. Joiners
    // stay passive and answer the offers they receive.
    if (topology !== 'mesh') return;
    if (phase !== 'active') {
      // Our roster has not landed yet, so it cannot list this peer. Remember
      // them and offer as soon as the server activates the call.
      if (phase === 'joining') lateJoiners.add(payload.from);
      return;
    }
    await offerTo(entry);
  };

  const offer = async (payload: GroupCallOfferRelay): Promise<void> => {
    if (groupId === null || payload.groupId !== groupId || phase !== 'active') return;
    if (payload.from === deps.selfUserId) return;

    const stream = await ensureLocalStream();
    if (stream === null || phase !== 'active') return;

    let entry = peers.get(payload.from);
    if (entry === undefined) {
      entry = {
        userId: payload.from,
        username: payload.fromUsername,
        pc: null,
        stream: null,
        screenStream: null,
        sharing: false,
      };
      peers.set(payload.from, entry);
    }
    if (entry.pc !== null) return;

    const pc = createPc(entry);
    entry.pc = pc;
    deps.addTracks(pc, stream);
    notify();
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: payload.sdp });
      await flushIce(entry.userId, pc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      deps.emit(EVENTS.CLIENT.GROUP_CALL_ANSWER, {
        groupId,
        to: entry.username,
        sdp: answer.sdp ?? '',
      });
    } catch {
      closePeer(entry.userId);
      notify();
    }
  };

  const answer = async (payload: GroupCallAnswerRelay): Promise<void> => {
    if (groupId === null || payload.groupId !== groupId) return;
    const entry = peers.get(payload.from);
    if (entry === undefined || entry.pc === null) return;
    try {
      await entry.pc.setRemoteDescription({ type: 'answer', sdp: payload.sdp });
      await flushIce(payload.from, entry.pc);
    } catch {}
  };

  const ice = async (payload: GroupCallIceRelay): Promise<void> => {
    if (groupId === null || payload.groupId !== groupId) return;
    let candidate: RTCIceCandidateInit;
    try {
      candidate = JSON.parse(payload.candidate) as RTCIceCandidateInit;
    } catch {
      return;
    }

    const entry = peers.get(payload.from);
    if (entry !== undefined && entry.pc !== null && entry.pc.remoteDescription !== null) {
      try {
        await entry.pc.addIceCandidate(candidate);
      } catch {}
      return;
    }
    const queued = pendingIce.get(payload.from) ?? [];
    queued.push(candidate);
    pendingIce.set(payload.from, queued);
  };

  const left = (payload: GroupCallLeftPayload): void => {
    if (groupId === null || payload.groupId !== groupId) return;
    if (payload.from === deps.selfUserId) {
      reset();
      return;
    }
    closePeer(payload.from);
    if (phase === 'idle' && peers.size === 0) groupId = null;
    notify();
  };

  // ── Item 13: SFU SFrame key coordination (pure rule in sfu-e2ee) ──

  const sfuKeySync = async (): Promise<void> => {
    if (disposed || topology !== 'sfu' || sfuHandle === null || groupId === null) return;
    const e2ee = deps.e2ee;
    if (e2ee === undefined) return;
    const identities = [deps.selfUserId, ...peers.keys()];
    const action = decideSfuKeyAction(deps.selfUserId, identities, sfuKeyState);
    if (action.kind === 'wait') return;
    if (action.kind === 'generate') {
      sfuKeyState = { key: action.key, generator: deps.selfUserId };
      try {
        await sfuHandle.setKey(action.key);
      } catch {
        sfuKeyState = null;
        return;
      }
    }
    const state = sfuKeyState;
    if (state === null) return;
    const envelope = encodeSfuKeyEnvelope(state.key, state.generator);
    const ciphertexts: { to: string; ciphertext: string; iv: string }[] = [];
    for (const entry of peers.values()) {
      if (!e2ee.hasSharedKey(entry.username)) continue;
      try {
        const { ciphertext, iv } = await e2ee.encrypt(entry.username, envelope);
        ciphertexts.push({ to: entry.username, ciphertext, iv });
      } catch {
        // No session with this peer yet — the next membership change retries.
      }
    }
    if (ciphertexts.length === 0) return;
    deps.emit(EVENTS.CLIENT.GROUP_CALL_KEY, { groupId, ciphertexts });
  };

  const scheduleSfuKeySync = (): void => {
    if (disposed || topology !== 'sfu' || sfuHandle === null) return;
    if (sfuKeyTimer !== null) clearTimeout(sfuKeyTimer);
    sfuKeyTimer = setTimeout(() => {
      sfuKeyTimer = null;
      void sfuKeySync();
    }, SFU_KEY_SYNC_DELAY_MS);
  };

  const sfuCredentials = async (payload: SfuCredentialsPayload): Promise<void> => {
    if (groupId === null || payload.groupId !== groupId) return;
    if (topology !== 'sfu' || phase === 'idle' || sfuHandle !== null) return;

    let connected: SfuHandle | null = null;
    try {
      const { connectSfuRoom } = await import('./sfu-call');
      const handle = await connectSfuRoom({
        groupId: payload.groupId,
        url: payload.url,
        token: payload.token,
        onPeers: (sfuPeers: readonly SfuPeer[]) => {
          if (groupId === null) return;
          peers.clear();
          for (const peer of sfuPeers) {
            if (peer.userId === deps.selfUserId) continue;
            peers.set(peer.userId, {
              userId: peer.userId,
              username: peer.username,
              pc: null,
              stream: peer.stream,
              screenStream: peer.screenStream,
              sharing: peer.screenStream !== null,
            });
          }
          localStream = connected?.localStream() ?? null;
          localScreenStream = connected?.localScreenStream() ?? null;
          phase = 'active';
          notify();
          // Membership changed inside the room: re-run the key rule.
          scheduleSfuKeySync();
        },
        onSpeaking: (userId) => {
          if (speakingUserId === userId) return;
          speakingUserId = userId;
          notify();
        },
        onDisconnected: () => {
          sfuHandle = null;
          if (phase !== 'idle') reset();
        },
      });
      connected = handle;
      sfuHandle = handle;
      localStream = handle.localStream();
      localScreenStream = handle.localScreenStream();
      phase = 'active';
      notify();
      scheduleSfuKeySync();
    } catch {
      // Any failure here is a connect/publish problem (LiveKit unreachable,
      // ICE timeout, no camera) — the backend's "not configured" error
      // travels separately over the socket error event.
      deps.onError('Could not join the group call.');
      reset();
    }
  };

  // ── Item 13: raise-hand ──

  const hand = (payload: GroupCallHandRelay): void => {
    if (groupId === null || payload.groupId !== groupId || phase === 'idle') return;
    // Own relays included: the server fans the change out to every member,
    // so the relay is the single source of truth for both sides.
    const next = { ...hands };
    if (payload.raised) {
      next[payload.from] = true;
    } else {
      delete next[payload.from];
    }
    hands = next;
    notify();
  };

  const handState = (payload: GroupCallHandStatePayload): void => {
    if (groupId === null || payload.groupId !== groupId) return;
    hands = handsFromSnapshot(payload.hands);
    notify();
  };

  const setHand = (raised: boolean): void => {
    if (groupId === null || phase === 'idle') return;
    // The server fans the change out to every member (ourselves included);
    // apply ours from that relay so state has a single source of truth.
    deps.emit(EVENTS.CLIENT.GROUP_CALL_HAND, { groupId, raised });
  };

  // ── Item 13: mute / camera / share / devices ──

  const setMuted = (nextMuted: boolean): void => {
    if (muted === nextMuted) return;
    muted = nextMuted;
    if (topology === 'sfu') {
      void sfuHandle?.setMicrophone(!nextMuted).catch(() => {});
    } else {
      setStreamKindEnabled(localStream, 'audio', !nextMuted);
    }
    notify();
  };

  const setCameraOff = (nextOff: boolean): void => {
    if (cameraOff === nextOff) return;
    cameraOff = nextOff;
    if (topology === 'sfu') {
      void sfuHandle?.setCamera(!nextOff).catch(() => {});
    } else {
      setStreamKindEnabled(localStream, 'video', !nextOff);
    }
    notify();
  };

  const shareController: MeshShareController = createMeshShareController({
    targets: () => {
      const targets: { replaceTrack: (track: MediaStreamTrack | null) => Promise<void> }[] = [];
      for (const entry of peers.values()) {
        const pc = entry.pc;
        if (pc === null) continue;
        const sender = pc.getSenders().find((candidate) => candidate.track?.kind === 'video');
        if (sender !== undefined) targets.push(sender);
      }
      return targets;
    },
    getDisplayMedia: () => navigator.mediaDevices.getDisplayMedia({ video: true }),
    acquireCamera: () => getUserMedia(false, true),
    currentLocalVideo: () => localStream?.getVideoTracks()[0] ?? null,
    onLocalStreamTrack: (next, previous) => {
      if (localStream !== null) {
        if (previous !== null) localStream.removeTrack(previous);
        if (next !== null) {
          // A re-acquired camera comes back enabled; respect a camera the
          // user turned off before (or during) the share.
          next.enabled = !cameraOff;
          localStream.addTrack(next);
        }
      }
      notify();
    },
    // The OS share bar can stop the share without going through us —
    // refresh the tile flags and re-tell every peer.
    onSharingChange: () => {
      if (disposed) return;
      notify();
      broadcastShareState();
    },
    onError: deps.onError,
  });

  const startShare = async (): Promise<boolean> => {
    if (phase === 'idle' || groupId === null) return false;
    if (topology === 'sfu') {
      if (sfuHandle === null || localScreenStream !== null) return localScreenStream !== null;
      try {
        await sfuHandle.setScreenShare(true);
        localScreenStream = sfuHandle.localScreenStream();
        notify();
        return true;
      } catch {
        return false; // user cancelled the OS picker
      }
    }
    const stream = await ensureLocalStream();
    if (stream === null) return false;
    const started = await shareController.start();
    if (started) {
      notify();
      broadcastShareState();
    }
    return started;
  };

  const stopShare = async (): Promise<void> => {
    if (topology === 'sfu') {
      if (sfuHandle === null || localScreenStream === null) return;
      try {
        await sfuHandle.setScreenShare(false);
      } catch {}
      localScreenStream = sfuHandle.localScreenStream();
      notify();
      return;
    }
    if (!shareController.sharing) return;
    await shareController.stop();
    notify();
    broadcastShareState();
  };

  const setInputDevice = async (kind: InputDeviceKind, deviceId: string): Promise<boolean> => {
    if (phase === 'idle') return false;
    // While sharing, the screen track owns the video sender — a camera
    // swap would displace it (the stop-share path re-acquires the camera).
    if (kind === 'video' && localSharingNow()) return false;
    if (topology === 'sfu') {
      if (sfuHandle === null) return false;
      const ok = await sfuHandle.switchDevice(kind, deviceId);
      if (ok) notify();
      return ok;
    }
    const pcs: RTCPeerConnection[] = [];
    for (const entry of peers.values()) {
      if (entry.pc !== null) pcs.push(entry.pc);
    }
    const ok = await swapInputDevice({
      pcs,
      localStream,
      kind,
      deviceId,
      wasEnabled: kind === 'audio' ? !muted : !cameraOff,
    });
    if (ok) notify();
    return ok;
  };

  // ── Item 13: incoming SFU key envelope ──

  const sfuKey = async (payload: GroupCallKeyRelay): Promise<void> => {
    if (disposed || topology !== 'sfu' || sfuHandle === null || groupId === null) return;
    if (payload.groupId !== groupId) return;
    const e2ee = deps.e2ee;
    if (e2ee === undefined) return;
    const entry = payload.ciphertexts.find((candidate) => candidate.to === deps.selfUsername);
    if (entry === undefined) return;
    let plaintext: string;
    try {
      plaintext = await e2ee.decrypt(payload.fromUsername, entry.ciphertext, entry.iv);
    } catch {
      return;
    }
    const envelope = decodeSfuKeyEnvelope(plaintext);
    if (envelope === null) return;
    if (!shouldAdoptSfuKey(sfuKeyState, envelope.generator)) return;
    sfuKeyState = envelope;
    try {
      await sfuHandle.setKey(envelope.key);
    } catch {
      sfuKeyState = null;
    }
  };

  const leave = (): void => {
    if (phase === 'idle') return;
    if (topology === 'mesh' && groupId !== null) {
      deps.emit(EVENTS.CLIENT.GROUP_CALL_LEAVE, { groupId });
    }
    reset();
  };

  const serverError = (): void => {
    if (phase === 'joining') leave();
  };

  const dispose = (): void => {
    disposed = true;
    clearResources();
    phase = 'idle';
    groupId = null;
    topology = 'mesh';
  };

  return {
    join,
    roster,
    joined,
    offer,
    answer,
    ice,
    left,
    sfuCredentials,
    hand,
    handState,
    setHand,
    setMuted,
    setCameraOff,
    toggleMute: () => {
      const next = !muted;
      setMuted(next);
      return next;
    },
    toggleCamera: () => {
      const next = !cameraOff;
      setCameraOff(next);
      return next;
    },
    startShare,
    stopShare,
    setInputDevice,
    sfuKey,
    leave,
    serverError,
    dispose,
  };
}

export const EMPTY_GROUP_CALL = EMPTY;
