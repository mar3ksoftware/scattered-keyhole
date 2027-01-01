import type { ReactNode } from 'react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  useRef,
  useState,
} from 'react';
import {
  type AudioSettings,
  applyBitrateToConnection,
  applyStreamSink,
  buildAudioConstraints,
  loadAudioSettings,
  sanitizeAudioSettings,
  saveAudioSettings,
} from '../lib/audioSettings';
import {
  type AvatarEntry,
  clearAvatarStore,
  encryptAvatar,
  getAvatar,
  ingestAvatarEnvelope,
  prepareAvatar,
  putAvatar,
  uploadAvatar,
  wrapAvatarEnvelope,
} from '../lib/avatar';
import {
  addBlocked,
  isBlocked,
  readBlocked as readBlockedList,
  removeBlocked,
} from '../lib/blocks';
import {
  appendCallChat,
  type CallChatMessage,
  clipCallChatText,
  decryptCallChatEntry,
  encryptCallChatDm,
  encryptCallChatGroup,
} from '../lib/call-chat';
import { type InputDeviceKind, setStreamKindEnabled, swapInputDevice } from '../lib/call-controls';
import {
  applyCallHandPair,
  CALL_HAND_DOWN,
  type CallHandPair,
  type HandState,
} from '../lib/call-hand';
import { addTracks, createPeerConnection, getUserMedia, sendShareState } from '../lib/calls';
import { conversationKeyFor, conversationKeyOfMessage, relayKeyFor } from '../lib/conversation';
import { clearLinkedDevice, getDeviceId, loadLinkedDevice } from '../lib/device-id';
import {
  buildDeviceLoginPayload,
  DEVICE_LOGIN_MESSAGES,
  DevicesController,
  WEB_DEVICE_NAME,
} from '../lib/devices';
import { E2eeSession } from '../lib/e2ee-session';
import { expForTimer, parseEnvelope, wrapPollEnvelope, wrapTextEnvelope } from '../lib/envelope';
import {
  createGroupCallController,
  EMPTY_GROUP_CALL,
  type GroupCallController,
  type GroupCallPeer,
  type GroupCallPhase,
  type GroupCallSnapshot,
} from '../lib/group-calls';
import {
  applyGroupSelfDestruct,
  applyGroupUpdated,
  buildGroupCreatePayload,
  canSaveGroupEdit,
  normalizeGroupInfo,
} from '../lib/group-meta';
import { clearMediaCache, MediaError, prepareAndUpload } from '../lib/media';
import { mentionsMe } from '../lib/mentions';
import { createPendingOps } from '../lib/pending-ops';
import { applyPin, clearPinForMessage, pinTargetState } from '../lib/pins';
import { ballotToWire, validateBallot, wireToBallot } from '../lib/polls';
import { validateProfile } from '../lib/profile';
import { createPttController, isTypingTarget, type PttController } from '../lib/ptt';
import { purgeExpired, shouldStoreAtIngestion, startPurgeInterval } from '../lib/purge';
import { pushRecentCall, type RecentCall } from '../lib/recent-calls';
import { createMeshShareController, type MeshShareController } from '../lib/screen-share';
import { getSocket } from '../lib/socket';
import {
  applyDisappearing,
  effectiveTimerSeconds,
  isPresetSeconds,
  timerSecondsOf,
} from '../lib/timer';
import type {
  CallTopology,
  ConversationTarget,
  DecryptedGroupMessage,
  DecryptedMessage,
  GroupInfo,
  GroupInviteDto,
  GroupJoinErrorPayload,
  GroupJoinRequestDto,
  KickTally,
  LoginPayload,
  MediaDescriptor,
  PollBallot,
  PollMode,
  PollState,
  PrivateMessage,
  ProfileEntry,
  ReactionAgg,
  ReplyRef,
  ReportSendPayload,
  UnreadEntry,
  UserInfo,
} from '../types';
import { CONSTANTS, EVENTS } from '../types';

// Client re-sends typing:send at this cadence while a burst is live; the
// backend debounces duplicates per (sender, target, active) within 3 s.
const TYPING_REPEAT_MS = 4_000;
// Receiver-side auto-hide: an indicator disappears even if active:false is lost.
const TYPING_HIDE_MS = 6_000;

const noopOp = () => {};

type ChatState = {
  readonly user: null | {
    readonly userId: string;
    readonly username: string;
    readonly isGuest: boolean;
  };
  readonly users: readonly UserInfo[];
  readonly messages: readonly DecryptedMessage[];
  readonly groups: readonly GroupInfo[];
  readonly groupMessages: readonly DecryptedGroupMessage[];
  readonly directory: readonly string[];
  readonly kickTallies: readonly KickTally[];
  readonly connectionStatus: 'connecting' | 'connected' | 'disconnected';
  readonly callState: 'idle' | 'calling' | 'incoming' | 'connected';
  readonly callPeer: string | null;
  readonly error: string | null;
  readonly openConversation: ConversationTarget | null;
  readonly unread: Readonly<Record<string, UnreadEntry>>;
  readonly reactions: Readonly<Record<string, ReactionAgg>>;
  // DM peer → highest receipt:read upTo we received from them.
  readonly readUpTo: Readonly<Record<string, number>>;
  // Conversation-scoped typing keys → expiry timestamp of the last active flag.
  readonly typing: Readonly<Record<string, number>>;
  readonly profiles: Readonly<Record<string, ProfileEntry>>;
  // pollId → tallies + closed flag; polls live only in ciphertext (B3).
  readonly polls: Readonly<Record<string, PollState>>;
  // ── Item 12: device-local blocks, invites, join requests ──
  // Usernames blocked on this device only (never synced, server sees none).
  readonly blocked: readonly string[];
  // groupId → invite metadata for the moderator invites dialog.
  readonly groupInvites: Readonly<Record<string, readonly GroupInviteDto[]>>;
  // groupId → pending join requests (moderator+ view).
  readonly joinRequests: Readonly<Record<string, readonly GroupJoinRequestDto[]>>;
  // Conversation key → pinned message id (Tier-3 B): one pin slot per
  // conversation, client-side state only — the server stores nothing.
  readonly pins: Readonly<Record<string, string>>;
  // DM timer seconds keyed by conversation key; group timers live on
  // GroupInfo.disappearing so snapshots stay the single source for groups.
  readonly dmDisappearing: Readonly<Record<string, number>>;
  // ── Item 13: in-call state (client RAM only, wiped with the call) ──
  readonly callChat: readonly CallChatMessage[];
  readonly groupCallChat: readonly CallChatMessage[];
  readonly recentCalls: readonly RecentCall[];
  readonly callHand: CallHandPair;
};

// Exported for the reducer unit tests (chat wipe on call end, redial
// logout wipe) — the provider is the only production consumer.
export const initialState: ChatState = {
  user: null,
  users: [],
  messages: [],
  groups: [],
  groupMessages: [],
  directory: [],
  kickTallies: [],
  connectionStatus: 'connecting',
  error: null,
  openConversation: null,
  unread: {},
  reactions: {},
  readUpTo: {},
  typing: {},
  profiles: {},
  polls: {},
  blocked: readBlockedList(),
  groupInvites: {},
  joinRequests: {},
  pins: {},
  dmDisappearing: {},
  callState: 'idle',
  callPeer: null,
  callChat: [],
  groupCallChat: [],
  recentCalls: [],
  callHand: CALL_HAND_DOWN,
};

type ChatAction =
  | {
      type: 'SET_USER';
      payload: { readonly userId: string; readonly username: string; readonly isGuest: boolean };
    }
  | { type: 'LOGOUT' }
  | { type: 'SET_USERS'; payload: readonly UserInfo[] }
  | { type: 'ADD_USER'; payload: UserInfo }
  | { type: 'UPDATE_PRESENCE'; payload: { readonly userId: string; readonly lastActiveAt: number } }
  | { type: 'REMOVE_USER'; payload: string }
  | { type: 'ADD_MESSAGE'; payload: DecryptedMessage }
  | { type: 'REPLACE_DM_MESSAGE'; payload: DecryptedMessage }
  | { type: 'SET_GROUPS'; payload: readonly GroupInfo[] }
  | { type: 'ADD_GROUP'; payload: GroupInfo }
  | { type: 'REMOVE_GROUP'; payload: string }
  // Item 15.2: full-state rule apply; a purged room drops everywhere.
  | {
      type: 'APPLY_SELFDESTRUCT';
      payload: {
        readonly groupId: string;
        readonly destroyAt: number | null;
        readonly idleDays: number | null;
      };
    }
  | { type: 'PURGE_GROUP'; payload: string }
  | { type: 'ADD_GROUP_MESSAGE'; payload: DecryptedGroupMessage }
  | { type: 'SET_DIRECTORY'; payload: readonly string[] }
  | { type: 'ADD_DIRECTORY_USER'; payload: string }
  | { type: 'SET_KICK_TALLIES'; payload: readonly KickTally[] }
  | { type: 'UPSERT_KICK_TALLY'; payload: KickTally }
  | {
      type: 'SET_CONNECTION_STATUS';
      payload: 'connecting' | 'connected' | 'disconnected';
    }
  | { type: 'SET_ERROR'; payload: string | null }
  | { type: 'OPEN_CONVERSATION'; payload: ConversationTarget | null }
  | { type: 'CLEAR_UNREAD'; payload: string }
  | { type: 'INCREMENT_UNREAD'; payload: { readonly key: string; readonly mention: boolean } }
  | {
      type: 'SET_REACTION';
      payload: {
        readonly targetId: string;
        readonly emoji: string;
        readonly username: string;
        readonly active: boolean;
      };
    }
  | { type: 'SET_READ'; payload: { readonly peer: string; readonly upTo: number } }
  | { type: 'SET_TYPING'; payload: { readonly key: string; readonly expiresAt: number } }
  | { type: 'CLEAR_TYPING_KEY'; payload: string }
  | { type: 'CLEAR_TYPING' }
  | {
      type: 'SET_PROFILE';
      payload: { readonly username: string; readonly displayName: string; readonly status: string };
    }
  | {
      type: 'SET_PROFILES';
      payload: readonly {
        readonly username: string;
        readonly displayName: string;
        readonly status: string;
      }[];
    }
  | {
      type: 'EDIT_MESSAGE';
      payload: {
        readonly targetId: string;
        readonly body: string;
        readonly reply: ReplyRef | null;
        readonly edited: boolean;
      };
    }
  | { type: 'DELETE_MESSAGE'; payload: { readonly targetId: string; readonly deleted: boolean } }
  | {
      type: 'SET_POLL_VOTE';
      payload: {
        readonly pollId: string;
        readonly username: string;
        readonly ballot: PollBallot | null;
      };
    }
  | { type: 'SET_BLOCKED'; payload: readonly string[] }
  | {
      type: 'SET_GROUP_INVITES';
      payload: { readonly groupId: string; readonly invites: readonly GroupInviteDto[] };
    }
  | {
      type: 'SET_JOIN_REQUESTS';
      payload: { readonly groupId: string; readonly requests: readonly GroupJoinRequestDto[] };
    }
  | {
      type: 'SET_POLL_CLOSED';
      payload: { readonly pollId: string; readonly closed: boolean };
    }
  | {
      // `targetId: null` clears the slot (unpin is slot-wide, v1).
      type: 'SET_PIN';
      payload: { readonly key: string; readonly targetId: string | null };
    }
  | {
      // Relay apply with the poll-style ignore rules (Tier-3 B).
      type: 'APPLY_PIN_RELAY';
      payload: { readonly key: string; readonly targetId: string; readonly pinned: boolean };
    }
  | { type: 'PURGE_EXPIRED'; payload: { readonly nowMs: number } }
  | { type: 'SET_DISAPPEARING'; payload: { readonly key: string; readonly seconds: number } }
  | {
      // Full-state apply from group:updated; unknown groups are ignored.
      type: 'UPDATE_GROUP';
      payload: {
        readonly groupId: string;
        readonly name: string;
        readonly description: string;
        readonly topology?: CallTopology;
      };
    }
  | {
      type: 'SET_CALL_STATE';
      payload: {
        readonly state: 'idle' | 'calling' | 'incoming' | 'connected';
        readonly peer: string | null;
      };
    }
  // ── Item 13 ──
  | { type: 'SET_CALL_CHAT'; payload: CallChatMessage }
  | { type: 'WIPE_GROUP_CALL_CHAT' }
  | { type: 'SET_GROUP_CALL_CHAT'; payload: CallChatMessage }
  | { type: 'PUSH_RECENT_CALL'; payload: RecentCall }
  | { type: 'SET_CALL_HAND'; payload: { readonly who: 'self' | 'peer'; readonly raised: boolean } };

export function reducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'SET_USER':
      return { ...state, user: action.payload };
    case 'LOGOUT':
      return {
        ...state,
        user: null,
        users: [],
        messages: [],
        groups: [],
        groupMessages: [],
        directory: [],
        kickTallies: [],
        error: null,
        openConversation: null,
        unread: {},
        reactions: {},
        readUpTo: {},
        typing: {},
        profiles: {},
        polls: {},
        pins: {},
        dmDisappearing: {},
        // Item 13: redial + in-call transcripts are RAM-only; logout wipes
        // them by construction (never persisted anywhere).
        callChat: [],
        groupCallChat: [],
        recentCalls: [],
        callHand: CALL_HAND_DOWN,
        callState: 'idle',
        callPeer: null,
      };
    case 'SET_USERS':
      return { ...state, users: action.payload };
    case 'ADD_USER': {
      // `user:joined` is re-emitted on reconnect, so upsert instead of append.
      const index = state.users.findIndex((u) => u.userId === action.payload.userId);
      if (index === -1) {
        return { ...state, users: [...state.users, action.payload] };
      }
      const users = state.users.slice();
      users[index] = action.payload;
      return { ...state, users };
    }
    case 'REMOVE_USER':
      return { ...state, users: state.users.filter((u) => u.userId !== action.payload) };
    case 'UPDATE_PRESENCE': {
      const existing = state.users.find((u) => u.userId === action.payload.userId);
      if (existing === undefined) return state;
      const users = state.users.map((u) =>
        u.userId === action.payload.userId
          ? { ...u, lastActiveAt: action.payload.lastActiveAt }
          : u,
      );
      return { ...state, users };
    }
    case 'ADD_MESSAGE':
      return { ...state, messages: [...state.messages, action.payload] };
    case 'REPLACE_DM_MESSAGE': {
      // A deferred decryption succeeded: swap the placeholder for the real
      // content, but never clobber a message that was later edited.
      const incoming = action.payload;
      return {
        ...state,
        messages: state.messages.map((message) =>
          message.id === incoming.id && message.decryptionFailed ? incoming : message,
        ),
      };
    }
    case 'SET_GROUPS':
      // Normalized on ingress: old servers omit description/disappearing.
      return { ...state, groups: action.payload.map(normalizeGroupInfo) };
    case 'ADD_GROUP': {
      // Full group state — re-sent on create and every membership change; replace on same id.
      const incoming = normalizeGroupInfo(action.payload);
      const index = state.groups.findIndex((g) => g.groupId === incoming.groupId);
      if (index === -1) {
        return { ...state, groups: [...state.groups, incoming] };
      }
      const groups = state.groups.slice();
      groups[index] = incoming;
      return { ...state, groups };
    }
    case 'REMOVE_GROUP':
      return { ...state, groups: state.groups.filter((g) => g.groupId !== action.payload) };
    case 'APPLY_SELFDESTRUCT': {
      const groups = applyGroupSelfDestruct(state.groups, action.payload);
      // Unknown group: same reference, no state swap (contract as UPDATE_GROUP).
      return groups === state.groups ? state : { ...state, groups };
    }
    case 'PURGE_GROUP': {
      // Item 15.2: `group:deleted` — the room is gone, so every local
      // trace of it goes: the row, its timeline, the unread entry, the
      // pin and any kick tally (group messages are pairwise ciphertext,
      // there is no group key store to wipe).
      const groupId = action.payload;
      const key = `group:${groupId}`;
      const hasGroup = state.groups.some((g) => g.groupId === groupId);
      const hasMessages = state.groupMessages.some((m) => m.groupId === groupId);
      const hasTally = state.kickTallies.some((t) => t.groupId === groupId);
      const hasUnread = state.unread[key] !== undefined;
      const hasPin = state.pins[key] !== undefined;
      if (!hasGroup && !hasMessages && !hasTally && !hasUnread && !hasPin) return state;
      const unread = { ...state.unread };
      delete unread[key];
      const pins = { ...state.pins };
      delete pins[key];
      return {
        ...state,
        groups: state.groups.filter((g) => g.groupId !== groupId),
        groupMessages: state.groupMessages.filter((m) => m.groupId !== groupId),
        kickTallies: state.kickTallies.filter((t) => t.groupId !== groupId),
        unread,
        pins,
      };
    }
    case 'SET_DIRECTORY':
      return { ...state, directory: action.payload };
    case 'ADD_DIRECTORY_USER':
      if (state.directory.includes(action.payload)) {
        return state;
      }
      return { ...state, directory: [...state.directory, action.payload] };
    case 'SET_KICK_TALLIES':
      return { ...state, kickTallies: action.payload };
    case 'UPSERT_KICK_TALLY': {
      const index = state.kickTallies.findIndex((t) => t.groupId === action.payload.groupId);
      if (index === -1) {
        return { ...state, kickTallies: [...state.kickTallies, action.payload] };
      }
      const kickTallies = state.kickTallies.slice();
      kickTallies[index] = action.payload;
      return { ...state, kickTallies };
    }
    case 'ADD_GROUP_MESSAGE':
      return { ...state, groupMessages: [...state.groupMessages, action.payload] };
    case 'SET_CONNECTION_STATUS':
      return { ...state, connectionStatus: action.payload };
    case 'SET_ERROR':
      return { ...state, error: action.payload };
    case 'OPEN_CONVERSATION': {
      const target = action.payload;
      if (target === null) return { ...state, openConversation: null };
      const key = conversationKeyFor(target);
      const previous = state.unread[key];
      return {
        ...state,
        openConversation: target,
        unread:
          previous === undefined
            ? state.unread
            : { ...state.unread, [key]: { count: 0, mention: false } },
      };
    }
    case 'CLEAR_UNREAD': {
      const previous = state.unread[action.payload];
      if (previous === undefined || (previous.count === 0 && !previous.mention)) return state;
      return {
        ...state,
        unread: { ...state.unread, [action.payload]: { count: 0, mention: false } },
      };
    }
    case 'INCREMENT_UNREAD': {
      const previous = state.unread[action.payload.key] ?? { count: 0, mention: false };
      return {
        ...state,
        unread: {
          ...state.unread,
          [action.payload.key]: {
            count: previous.count + 1,
            mention: previous.mention || action.payload.mention,
          },
        },
      };
    }
    case 'SET_REACTION': {
      const { targetId, emoji, username, active } = action.payload;
      const merged: Record<string, readonly string[]> = {};
      for (const [key, value] of Object.entries(state.reactions[targetId] ?? {})) {
        if (key !== emoji) merged[key] = value;
      }
      const reactors = new Set(merged[emoji] ?? []);
      if (active) reactors.add(username);
      else reactors.delete(username);
      if (reactors.size > 0) merged[emoji] = Array.from(reactors);
      return { ...state, reactions: { ...state.reactions, [targetId]: merged } };
    }
    case 'SET_READ': {
      const previous = state.readUpTo[action.payload.peer] ?? 0;
      if (action.payload.upTo <= previous) return state;
      return {
        ...state,
        readUpTo: { ...state.readUpTo, [action.payload.peer]: action.payload.upTo },
      };
    }
    case 'SET_TYPING':
      return {
        ...state,
        typing: { ...state.typing, [action.payload.key]: action.payload.expiresAt },
      };
    case 'CLEAR_TYPING_KEY': {
      if (!(action.payload in state.typing)) return state;
      const typing: Record<string, number> = {};
      for (const [key, expiresAt] of Object.entries(state.typing)) {
        if (key !== action.payload) typing[key] = expiresAt;
      }
      return { ...state, typing };
    }
    case 'CLEAR_TYPING':
      if (Object.keys(state.typing).length === 0) return state;
      return { ...state, typing: {} };
    case 'SET_PROFILE':
      return {
        ...state,
        profiles: {
          ...state.profiles,
          [action.payload.username]: {
            displayName: action.payload.displayName,
            status: action.payload.status,
          },
        },
      };
    case 'SET_PROFILES': {
      const profiles = { ...state.profiles };
      for (const entry of action.payload) {
        profiles[entry.username] = { displayName: entry.displayName, status: entry.status };
      }
      return { ...state, profiles };
    }
    case 'EDIT_MESSAGE': {
      const { targetId, body, reply, edited } = action.payload;
      const applyToMessage = (message: DecryptedMessage): DecryptedMessage =>
        message.id === targetId ? { ...message, body, reply, edited } : message;
      const applyToGroupMessage = (message: DecryptedGroupMessage): DecryptedGroupMessage =>
        message.id === targetId ? { ...message, body, reply, edited } : message;
      return {
        ...state,
        messages: state.messages.map(applyToMessage),
        groupMessages: state.groupMessages.map(applyToGroupMessage),
      };
    }
    case 'DELETE_MESSAGE': {
      const { targetId, deleted } = action.payload;
      const applyToMessage = (message: DecryptedMessage): DecryptedMessage =>
        message.id === targetId ? { ...message, deleted } : message;
      const applyToGroupMessage = (message: DecryptedGroupMessage): DecryptedGroupMessage =>
        message.id === targetId ? { ...message, deleted } : message;
      // A tombstoned message can no longer hold a pin (spec B).
      let pins = state.pins;
      if (deleted) {
        const hit =
          state.messages.find((m) => m.id === targetId) ??
          state.groupMessages.find((m) => m.id === targetId);
        if (hit !== undefined)
          pins = clearPinForMessage(pins, conversationKeyOfMessage(hit), targetId);
      }
      return {
        ...state,
        messages: state.messages.map(applyToMessage),
        groupMessages: state.groupMessages.map(applyToGroupMessage),
        pins,
      };
    }
    case 'SET_POLL_VOTE': {
      const { pollId, username, ballot } = action.payload;
      const existing = state.polls[pollId];
      const tallies: Record<string, PollBallot> = { ...(existing?.tallies ?? {}) };
      if (ballot === null) {
        // Rollback of an optimistic vote that never had a prior choice.
        if (!(username in tallies)) return state;
        delete tallies[username];
      } else {
        // Last write wins: a later vote replaces the same voter's earlier one.
        tallies[username] = ballot;
      }
      return {
        ...state,
        polls: { ...state.polls, [pollId]: { tallies, closed: existing?.closed ?? false } },
      };
    }
    case 'SET_BLOCKED':
      return { ...state, blocked: action.payload };
    case 'SET_GROUP_INVITES':
      return {
        ...state,
        groupInvites: { ...state.groupInvites, [action.payload.groupId]: action.payload.invites },
      };
    case 'SET_JOIN_REQUESTS':
      return {
        ...state,
        joinRequests: { ...state.joinRequests, [action.payload.groupId]: action.payload.requests },
      };
    case 'SET_POLL_CLOSED': {
      const { pollId, closed } = action.payload;
      const existing = state.polls[pollId];
      if ((existing?.closed ?? false) === closed) return state;
      return {
        ...state,
        polls: {
          ...state.polls,
          [pollId]: { tallies: existing?.tallies ?? {}, closed },
        },
      };
    }
    case 'SET_PIN':
      return { ...state, pins: applyPin(state.pins, action.payload.key, action.payload.targetId) };
    case 'APPLY_PIN_RELAY': {
      const { key, targetId, pinned } = action.payload;
      // Unpin clears the slot whatever it pointed at (slot-wide, v1); a pin
      // only lands when the target is present and not tombstoned.
      const targetState = pinTargetState(key, targetId, state.messages, state.groupMessages);
      return {
        ...state,
        pins: applyPin(state.pins, key, pinned ? targetId : null, targetState),
      };
    }
    case 'PURGE_EXPIRED': {
      const slice = {
        messages: state.messages,
        groupMessages: state.groupMessages,
        unread: state.unread,
        pins: state.pins,
      };
      const next = purgeExpired(slice, action.payload.nowMs);
      // Same slice back means nothing expired: keep the state reference.
      if (next === slice) return state;
      return { ...state, ...next };
    }
    case 'SET_DISAPPEARING': {
      const { key, seconds } = action.payload;
      const next = applyDisappearing(
        { groups: state.groups, dmDisappearing: state.dmDisappearing },
        key,
        seconds,
      );
      if (next.groups === state.groups && next.dmDisappearing === state.dmDisappearing) {
        return state;
      }
      return { ...state, groups: next.groups, dmDisappearing: next.dmDisappearing };
    }
    case 'UPDATE_GROUP':
      return { ...state, groups: applyGroupUpdated(state.groups, action.payload) };
    case 'SET_CALL_STATE': {
      // Item 13: going idle tears down everything call-scoped — the
      // transcript and hand flags live only while the call exists.
      if (action.payload.state === 'idle') {
        return {
          ...state,
          callState: 'idle',
          callPeer: null,
          callChat: [],
          callHand: CALL_HAND_DOWN,
        };
      }
      // A fresh call starts with a clean slate (decision 3: hands reset
      // at call start; any stale transcript from a previous call is gone).
      if (state.callState === 'idle') {
        return {
          ...state,
          callState: action.payload.state,
          callPeer: action.payload.peer,
          callChat: [],
          callHand: CALL_HAND_DOWN,
        };
      }
      return { ...state, callState: action.payload.state, callPeer: action.payload.peer };
    }
    case 'SET_CALL_CHAT':
      return { ...state, callChat: appendCallChat(state.callChat, action.payload) };
    case 'WIPE_GROUP_CALL_CHAT':
      if (state.groupCallChat.length === 0) return state;
      return { ...state, groupCallChat: [] };
    case 'SET_GROUP_CALL_CHAT':
      return { ...state, groupCallChat: appendCallChat(state.groupCallChat, action.payload) };
    case 'PUSH_RECENT_CALL':
      return {
        ...state,
        recentCalls: pushRecentCall(state.recentCalls, action.payload.peer, action.payload.at),
      };
    case 'SET_CALL_HAND':
      return {
        ...state,
        callHand: applyCallHandPair(state.callHand, action.payload.who, action.payload.raised),
      };
    default:
      return state;
  }
}

// ── Envelope-unwrapping message builders ────────────────────────────────

function bodyOfPlaintext(
  plaintext: string,
  decryptionFailed: boolean,
): {
  readonly body: string;
  readonly reply: ReplyRef | null;
  readonly media: DecryptedMessage['media'];
  readonly mediaCap?: string;
  readonly mediaAlbum?: readonly MediaDescriptor[];
  readonly poll: DecryptedMessage['poll'];
  readonly expiresAt: number | null;
  readonly burnSeconds: number | null;
  readonly isSystem: boolean;
} {
  // Poll questions stay out of `body` on purpose: unread/mention parsing
  // never sees them (C5), and the reply excerpt reads `poll.question`.
  if (decryptionFailed) {
    return {
      body: '',
      reply: null,
      media: null,
      poll: null,
      expiresAt: null,
      burnSeconds: null,
      isSystem: false,
    };
  }
  const parsed = parseEnvelope(plaintext);
  if (parsed.kind === 'media') {
    return {
      body: '',
      reply: null,
      media: parsed.descriptor,
      ...(parsed.cap !== undefined ? { mediaCap: parsed.cap } : {}),
      ...(parsed.al !== undefined ? { mediaAlbum: parsed.al } : {}),
      poll: null,
      expiresAt: parsed.expiresAt,
      burnSeconds: null,
      isSystem: false,
    };
  }
  if (parsed.kind === 'text') {
    return {
      body: parsed.body,
      reply: parsed.reply,
      media: null,
      poll: null,
      expiresAt: parsed.expiresAt,
      burnSeconds: parsed.burnSeconds ?? null,
      isSystem: false,
    };
  }
  if (parsed.kind === 'poll') {
    return {
      body: '',
      reply: null,
      media: null,
      poll: parsed.poll,
      expiresAt: parsed.expiresAt,
      burnSeconds: null,
      isSystem: false,
    };
  }
  if (parsed.kind === 'system') {
    return {
      body: parsed.text,
      reply: null,
      media: null,
      poll: null,
      expiresAt: parsed.expiresAt,
      burnSeconds: null,
      isSystem: true,
    };
  }
  if (parsed.kind === 'avatar') {
    // Avatar envelopes are diverted before this ever runs; the branch keeps
    // the mapping total so a stray one renders as an empty bubble, not JSON.
    return {
      body: '',
      reply: null,
      media: null,
      poll: null,
      expiresAt: null,
      burnSeconds: null,
      isSystem: false,
    };
  }
  return {
    body: parsed.text,
    reply: null,
    media: null,
    poll: null,
    expiresAt: parsed.expiresAt,
    burnSeconds: null,
    isSystem: false,
  };
}

function buildDecryptedMessage(
  msg: PrivateMessage,
  plaintext: string,
  decryptionFailed: boolean,
  isOwn: boolean,
): DecryptedMessage {
  const unwrapped = bodyOfPlaintext(plaintext, decryptionFailed);
  return {
    id: msg.id,
    from: msg.from,
    fromUsername: msg.fromUsername,
    to: msg.to,
    toUsername: msg.toUsername,
    plaintext,
    body: unwrapped.body,
    reply: unwrapped.reply,
    edited: false,
    deleted: false,
    timestamp: msg.timestamp,
    isOwn,
    decryptionFailed,
    media: unwrapped.media,
    ...(unwrapped.mediaCap !== undefined ? { mediaCap: unwrapped.mediaCap } : {}),
    ...(unwrapped.mediaAlbum !== undefined ? { mediaAlbum: unwrapped.mediaAlbum } : {}),
    poll: unwrapped.poll,
    // `expiresAt` is optional: absent when the envelope carried no valid `exp`.
    ...(unwrapped.expiresAt !== null ? { expiresAt: unwrapped.expiresAt } : {}),
    // Item 15.1: optional burn-on-read delay; absent when no valid `burn`.
    ...(unwrapped.burnSeconds !== null ? { burnSeconds: unwrapped.burnSeconds } : {}),
    ...(unwrapped.isSystem ? { isSystem: true } : {}),
  };
}

function buildDecryptedGroupMessage(
  msg: {
    readonly groupId: string;
    readonly from: string;
    readonly fromUsername: string;
    readonly id: string;
    readonly timestamp: number;
  },
  plaintext: string,
  decryptionFailed: boolean,
  isOwn: boolean,
): DecryptedGroupMessage {
  const unwrapped = bodyOfPlaintext(plaintext, decryptionFailed);
  return {
    id: msg.id,
    groupId: msg.groupId,
    from: msg.from,
    fromUsername: msg.fromUsername,
    plaintext,
    body: unwrapped.body,
    reply: unwrapped.reply,
    edited: false,
    deleted: false,
    timestamp: msg.timestamp,
    isOwn,
    decryptionFailed,
    media: unwrapped.media,
    ...(unwrapped.mediaCap !== undefined ? { mediaCap: unwrapped.mediaCap } : {}),
    ...(unwrapped.mediaAlbum !== undefined ? { mediaAlbum: unwrapped.mediaAlbum } : {}),
    poll: unwrapped.poll,
    // `expiresAt` is optional: absent when the envelope carried no valid `exp`.
    ...(unwrapped.expiresAt !== null ? { expiresAt: unwrapped.expiresAt } : {}),
    ...(unwrapped.isSystem ? { isSystem: true } : {}),
  };
}

// ── Shared helpers ──────────────────────────────────────────────────────

function scopePayload(
  target: ConversationTarget,
): { readonly to: string } | { readonly groupId: string } {
  return target.kind === 'dm' ? { to: target.username } : { groupId: target.groupId };
}

function sameConversation(a: ConversationTarget, b: ConversationTarget): boolean {
  if (a.kind === 'dm' && b.kind === 'dm') return a.username === b.username;
  if (a.kind === 'group' && b.kind === 'group') return a.groupId === b.groupId;
  return false;
}

function appIsFocused(): boolean {
  return document.hasFocus() && document.visibilityState === 'visible';
}

type StoredCredentials =
  | {
      readonly mode: 'login';
      readonly username: string;
      readonly password: string;
      readonly pin?: string;
    }
  | { readonly mode: 'guest'; readonly username: string };

type LoginCredentials = Extract<StoredCredentials, { readonly mode: 'login' }>;

function buildLoginPayload(credentials: LoginCredentials): LoginPayload {
  const device = { deviceId: getDeviceId(), name: WEB_DEVICE_NAME };
  return credentials.pin !== undefined && credentials.pin.length > 0
    ? {
        username: credentials.username,
        password: credentials.password,
        pin: credentials.pin,
        ...device,
      }
    : { username: credentials.username, password: credentials.password, ...device };
}

export type ChatContextValue = {
  readonly user: null | {
    readonly userId: string;
    readonly username: string;
    readonly isGuest: boolean;
  };
  readonly login: (username: string, password: string, pin?: string) => void;
  readonly register: (username: string, password: string, pin?: string) => void;
  readonly joinAsGuest: (username: string) => void;
  readonly logout: () => void;
  // Item 14: device pairing state machine behind Settings → Devices.
  readonly devicesController: DevicesController;
  readonly users: readonly UserInfo[];
  readonly messages: readonly DecryptedMessage[];
  readonly sendMessage: (
    toUsername: string,
    body: string,
    reply?: ReplyRef | null,
    burnSeconds?: number,
  ) => Promise<boolean>;
  readonly sendMediaMessage: (
    toUsername: string,
    file: File,
    durationSeconds?: number,
  ) => Promise<boolean>;
  // Item 11.1: composer path — one or many files with an optional caption;
  // the target decides the room claim (groups only).
  readonly sendMediaFiles: (
    files: readonly File[],
    target: ConversationTarget,
    caption?: string,
  ) => Promise<boolean>;
  readonly sendPollMessage: (
    toUsername: string,
    question: string,
    options: readonly string[],
    mode?: PollMode,
    correct?: readonly number[] | null,
  ) => Promise<boolean>;
  readonly groups: readonly GroupInfo[];
  readonly groupMessages: readonly DecryptedGroupMessage[];
  readonly directory: readonly string[];
  readonly kickTallies: readonly KickTally[];
  readonly createGroup: (
    name: string,
    members: readonly string[],
    description?: string,
    persistent?: boolean,
    topology?: CallTopology,
  ) => void;
  readonly sendGroupMessage: (
    groupId: string,
    body: string,
    reply?: ReplyRef | null,
  ) => Promise<boolean>;
  readonly sendGroupMediaMessage: (
    groupId: string,
    file: File,
    durationSeconds?: number,
  ) => Promise<boolean>;
  readonly sendGroupPollMessage: (
    groupId: string,
    question: string,
    options: readonly string[],
    mode?: PollMode,
    correct?: readonly number[] | null,
  ) => Promise<boolean>;
  readonly mediaToken: string | null;
  // Transient toast-style error (5 s); used by media save failures too.
  readonly showError: (message: string) => void;
  // ── E2EE avatars (item 10.1) ──
  // Pipeline runs client-side (crop/resize/re-encode/encrypt/upload), then
  // the key+fileId are announced to peers inside the encrypted path.
  readonly setAvatar: (file: File) => Promise<void>;
  readonly removeAvatar: () => Promise<void>;
  readonly addMember: (groupId: string, username: string) => void;
  readonly removeMember: (groupId: string, username: string) => void;
  readonly voteKick: (groupId: string, username: string) => void;
  readonly startCall: (peerUsername: string) => void;
  readonly acceptCall: () => void;
  readonly rejectCall: () => void;
  readonly endCall: () => void;
  // ── Audio settings (roadmap 8c) ──
  // Preferences, not chat data: persisted under `sk.audioSettings`.
  readonly audioSettings: AudioSettings;
  readonly updateAudioSettings: (patch: Partial<AudioSettings>) => void;
  readonly theme: 'dark' | 'light';
  readonly setTheme: (theme: 'dark' | 'light') => void;
  readonly callMuted: boolean;
  readonly toggleCallMute: () => void;
  readonly callRemoteStream: MediaStream | null;
  // ── Group calls ──
  readonly groupCallState: GroupCallPhase;
  readonly groupCallPeers: readonly GroupCallPeer[];
  readonly groupCallLocalStream: MediaStream | null;
  readonly groupCallGroupId: string | null;
  readonly groupCallTopology: CallTopology;
  readonly joinGroupCall: (groupId: string) => void;
  readonly leaveGroupCall: () => void;
  readonly setGroupTopology: (groupId: string, topology: CallTopology) => void;
  readonly setGroupPersistent: (groupId: string, persistent: boolean) => void;
  readonly loadGroupHistory: (groupId: string) => void;
  readonly starredIds: ReadonlySet<string>;
  readonly starMessage: (messageId: string, conversationKey: string, starred: boolean) => void;
  readonly loadStarred: () => void;
  readonly notifMuted: boolean;
  readonly setNotifMuted: (muted: boolean) => void;
  // Privacy-only mode (per device): default-ephemeral conversations.
  readonly privacyOnly: boolean;
  readonly setPrivacyOnly: (next: boolean) => void;
  readonly promoteMember: (groupId: string, username: string) => void;
  readonly demoteMember: (groupId: string, username: string) => void;
  readonly redactMessage: (target: ConversationTarget, targetId: string) => void;
  // Item 15.1: start the burn-on-read countdown for an incoming message.
  // Idempotent per message id — the clock starts on first render and never
  // restarts on re-render or remount.
  readonly startBurnCountdown: (
    target: ConversationTarget,
    messageId: string,
    seconds: number,
  ) => void;
  // ── Item 12: invites, roles, announce, report, block ──
  readonly createInvite: (
    groupId: string,
    keyHash: string,
    opts?: { expiresMs?: number; maxUses?: number; approval?: boolean },
  ) => void;
  readonly listInvites: (groupId: string) => void;
  readonly revokeInvite: (groupId: string, inviteId: string) => void;
  readonly joinGroupViaLink: (room: string, keyHash: string) => void;
  readonly loadJoinRequests: (groupId: string) => void;
  readonly decideJoinRequest: (groupId: string, username: string, approve: boolean) => void;
  readonly groupInvites: Readonly<Record<string, readonly GroupInviteDto[]>>;
  readonly joinRequests: Readonly<Record<string, readonly GroupJoinRequestDto[]>>;
  readonly setMemberRole: (
    groupId: string,
    username: string,
    role: 'admin' | 'moderator' | 'member',
  ) => void;
  readonly setAnnounceOnly: (groupId: string, enabled: boolean) => void;
  readonly sendReport: (report: ReportSendPayload) => void;
  // Device-local only: never synced, server sees nothing (item 12.4).
  readonly blocked: readonly string[];
  readonly blockUser: (username: string) => void;
  readonly unblockUser: (username: string) => void;
  readonly connectionStatus: 'connecting' | 'connected' | 'disconnected';
  readonly callState: 'idle' | 'calling' | 'incoming' | 'connected';
  readonly callPeer: string | null;
  // ── Item 13: in-call chat, raise-hand, redial, 1:1 controls ──
  // Transcripts live in RAM only and are wiped by the reducer when the
  // call goes idle; recentCalls is the memory-only redial list.
  readonly callChat: readonly CallChatMessage[];
  readonly groupCallChat: readonly CallChatMessage[];
  readonly recentCalls: readonly RecentCall[];
  readonly callHand: CallHandPair;
  readonly callCameraOff: boolean;
  readonly callSharing: boolean;
  readonly callPeerSharing: boolean;
  readonly callLocalStream: MediaStream | null;
  readonly sendCallChat: (text: string) => Promise<boolean>;
  readonly sendGroupCallChat: (text: string) => Promise<boolean>;
  readonly toggleCallHand: () => void;
  readonly toggleCallCamera: () => void;
  readonly startCallShare: () => Promise<boolean>;
  readonly stopCallShare: () => Promise<void>;
  readonly setCallInputDevice: (kind: InputDeviceKind, deviceId: string) => Promise<boolean>;
  // ── Item 13: group-call control bar state + actions ──
  readonly groupCallHands: HandState;
  readonly groupCallMuted: boolean;
  readonly groupCallCameraOff: boolean;
  readonly groupCallSharing: boolean;
  readonly groupCallSpeakingUserId: string | null;
  readonly groupCallLocalScreenStream: MediaStream | null;
  readonly toggleGroupMute: () => void;
  readonly toggleGroupCamera: () => void;
  readonly toggleGroupShare: () => Promise<void>;
  readonly toggleGroupHand: () => void;
  readonly setGroupInputDevice: (kind: InputDeviceKind, deviceId: string) => Promise<boolean>;
  readonly error: string | null;
  // ── Tier-1 features ──
  readonly unread: Readonly<Record<string, UnreadEntry>>;
  readonly reactions: Readonly<Record<string, ReactionAgg>>;
  readonly readUpTo: Readonly<Record<string, number>>;
  readonly typing: Readonly<Record<string, number>>;
  readonly profiles: Readonly<Record<string, ProfileEntry>>;
  readonly displayNameOf: (username: string) => string;
  readonly setOpenConversation: (target: ConversationTarget | null) => void;
  readonly sendTyping: (target: ConversationTarget) => void;
  readonly stopTyping: () => void;
  readonly toggleReaction: (target: ConversationTarget, targetId: string, emoji: string) => void;
  readonly editMessage: (
    target: ConversationTarget,
    targetId: string,
    body: string,
    reply: ReplyRef | null,
  ) => Promise<boolean>;
  readonly deleteMessage: (target: ConversationTarget, targetId: string) => void;
  readonly polls: Readonly<Record<string, PollState>>;
  readonly votePoll: (target: ConversationTarget, pollId: string, ballot: PollBallot) => void;
  readonly closePoll: (target: ConversationTarget, pollId: string) => void;
  readonly updateProfile: (displayName: string, status: string) => void;
  // ── Tier-3 features (A/B/C) ──
  // Conversation key → pinned message id; one slot per conversation.
  readonly pins: Readonly<Record<string, string>>;
  // DM conversation key → timer seconds; group timers live on GroupInfo.
  readonly dmDisappearing: Readonly<Record<string, number>>;
  readonly sendPin: (target: ConversationTarget, targetId: string, pinned: boolean) => void;
  readonly getSafetyNumber: (peerUsername: string) => Promise<string | null>;
  readonly setDisappearing: (target: ConversationTarget, seconds: number) => void;
  readonly updateGroup: (groupId: string, name: string, description: string) => void;
  readonly setGroupSelfDestruct: (
    groupId: string,
    patch: { readonly destroyAt?: number | null; readonly idleDays?: number | null },
  ) => void;
  // Public expiry seam (spec C): called by the 10 s sweeper and by tests.
  readonly purgeExpired: (nowMs?: number) => void;
};

export const ChatContext = createContext<ChatContextValue | null>(null);

export function useChat(): ChatContextValue {
  const ctx = useContext(ChatContext);
  if (ctx === null) {
    throw new Error('useChat must be used within ChatProvider');
  }
  return ctx;
}

// The backend reports auth/delivery failures as machine-readable reasons;
// translate them before they reach the user.
const FRIENDLY_REASONS: Readonly<Record<string, string>> = {
  invalid_credentials: 'Incorrect username or password.',
  username_taken: 'That username is already taken.',
  validation_failed: 'Please check your entries and try again.',
  rate_limited: 'Too many attempts. Please wait a moment and try again.',
  internal_error: 'Something went wrong. Please try again.',
  user_not_found: 'That user is not online.',
  user_disconnected: 'That user has disconnected.',
};

function friendlyReason(reason: string): string {
  return FRIENDLY_REASONS[reason] ?? reason;
}

export function ChatProvider({ children }: { readonly children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const socketRef = useRef(getSocket());
  const e2eeRef = useRef(new E2eeSession());
  // ── Tier-8 WebRTC ──
  const callPcRef = useRef<RTCPeerConnection | null>(null);
  const callLocalStreamRef = useRef<MediaStream | null>(null);
  const callRemoteStreamRef = useRef<MediaStream | null>(null);
  const pendingIceRef = useRef<RTCIceCandidate[]>([]);
  const pendingOfferSdpRef = useRef<string | null>(null);
  // Audio preferences are device-local (never chat data). The ref mirror lets
  // the call callbacks read the latest values without re-binding.
  const [audioSettings, setAudioSettings] = useState<AudioSettings>(() => loadAudioSettings());
  const [theme, setThemeState] = useState<'dark' | 'light'>(() => {
    try {
      const stored = localStorage.getItem('sk.theme');
      return stored === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });
  const [notifMuted, setNotifMutedState] = useState<boolean>(false);
  // Privacy-only mode (per device): conversations with no explicit timer
  // send with the 24h default. Persisted so the dial survives reloads.
  const [privacyOnly, setPrivacyOnlyState] = useState<boolean>(() => {
    try {
      return localStorage.getItem('sk.privacyMode') === '1';
    } catch {
      return false;
    }
  });
  const privacyOnlyRef = useRef(privacyOnly);
  const [starredIds, setStarredIds] = useState<ReadonlySet<string>>(() => new Set());
  const audioSettingsRef = useRef(audioSettings);
  const [callMuted, setCallMutedState] = useState(false);
  const callMutedRef = useRef(false);
  const [callRemoteStream, setCallRemoteStream] = useState<MediaStream | null>(null);
  // ── Item 13: 1:1 call surface (floating window) state ──
  const [callLocalStream, setCallLocalStream] = useState<MediaStream | null>(null);
  const [callCameraOff, setCallCameraOff] = useState(false);
  const callCameraOffRef = useRef(false);
  const [callSharing, setCallSharing] = useState(false);
  // Peer's share flag, pushed over the P2P `sk-share` channel (no server).
  const [callPeerSharing, setCallPeerSharing] = useState(false);
  const callShareRef = useRef<MeshShareController | null>(null);
  const pttRef = useRef<PttController | null>(null);
  // Group calls keep their own state and peer map; the 1:1 refs above are
  // never touched by the group-call controller.
  const [groupCall, setGroupCall] = useState<GroupCallSnapshot>(EMPTY_GROUP_CALL);
  const groupCallRef = useRef<GroupCallController | null>(null);
  // Mirror of the snapshot for callbacks that must not re-subscribe on
  // every call-state change (socket handlers, chat sends).
  const groupCallSnapshotRef = useRef<GroupCallSnapshot>(EMPTY_GROUP_CALL);
  const stateRef = useRef(state);
  // ── Deferred DM decryption ──
  // A flushed offline message (or one racing the key exchange on a fresh
  // login) can arrive before any key for its peer exists. Keep the wire
  // payload around and retry whenever the peer's key becomes usable; the
  // placeholder row is swapped in place by REPLACE_DM_MESSAGE.
  const pendingDecryptsRef = useRef(
    new Map<
      string,
      { readonly msg: PrivateMessage; readonly isOwn: boolean; readonly decryptWith: string }
    >(),
  );
  const retryPendingDecrypts = useCallback((peerUsername: string) => {
    const pending = pendingDecryptsRef.current;
    if (pending.size === 0) return;
    for (const [id, entry] of [...pending]) {
      if (entry.decryptWith !== peerUsername) continue;
      void e2eeRef.current
        .decrypt(entry.decryptWith, entry.msg.ciphertext, entry.msg.iv)
        .then((plaintext) => {
          pending.delete(id);
          if (ingestAvatarEnvelope(plaintext, entry.msg.fromUsername)) return;
          const built = buildDecryptedMessage(entry.msg, plaintext, false, entry.isOwn);
          if (!shouldStoreAtIngestion(built.expiresAt, Date.now())) return;
          dispatch({ type: 'REPLACE_DM_MESSAGE', payload: built });
        })
        .catch(() => {
          // Still no usable key — the placeholder stays; the next key
          // event for this peer tries again.
        });
    }
  }, []);
  // Rebind on every render so the current session (including the one
  // recreated by logout) always holds the latest retry handler. Key-ready
  // also pushes our current avatar to the fresh session (item 10.1); the
  // refs are assigned by the avatar block further down.
  const announceToPeerRef = useRef<((peerUsername: string) => void) | null>(null);
  const announceToGroupRef = useRef<((group: GroupInfo) => void) | null>(null);
  const handleKeyReady = useCallback(
    (peerUsername: string) => {
      retryPendingDecrypts(peerUsername);
      announceToPeerRef.current?.(peerUsername);
    },
    [retryPendingDecrypts],
  );
  e2eeRef.current.onKeyReady = handleKeyReady;
  const pendingGuestRef = useRef<string | null>(null);
  // Kept in memory only — never persisted to storage.
  const credentialsRef = useRef<StoredCredentials | null>(null);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Kept in memory only — never persisted to storage.
  const mediaTokenRef = useRef<string | null>(null);
  // Outgoing typing burst state: which conversation, and its repeat timer.
  const typingRef = useRef<{
    target: ConversationTarget | null;
    active: boolean;
    interval: ReturnType<typeof setInterval> | null;
  }>({ target: null, active: false, interval: null });
  // Auto-hide timers for incoming typing indicators, keyed like `typing`.
  const typingTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // Highest receipt:read upTo already sent per peer — keeps repeats off the
  // shared rate-limit bucket.
  const lastReceiptRef = useRef<Record<string, number>>({});
  // Optimistic reacts/edits/deletes/profiles awaiting a possible rejection;
  // message_rejected carries no correlation id, so replies are matched
  // newest-first within a short window (lib/pending-ops owns the rules).
  const pendingOps = useRef(createPendingOps()).current;
  const enqueueOp = pendingOps.enqueue;
  const runLatestPendingOp = pendingOps.runLatest;

  stateRef.current = state;
  audioSettingsRef.current = audioSettings;

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
  }, [theme]);

  // Protocol v1 (Tier-6 PQ): which side encapsulates the ML-KEM key is
  // decided by comparing usernames, so the E2EE session must know ours as
  // soon as it is known.
  const ownUsername = state.user?.username;
  useEffect(() => {
    if (ownUsername !== undefined) e2eeRef.current.setOwnUsername(ownUsername);
  }, [ownUsername]);

  const showError = useCallback((message: string) => {
    dispatch({ type: 'SET_ERROR', payload: message });
    if (errorTimerRef.current !== null) {
      clearTimeout(errorTimerRef.current);
    }
    errorTimerRef.current = setTimeout(() => {
      errorTimerRef.current = null;
      dispatch({ type: 'SET_ERROR', payload: null });
    }, 5000);
  }, []);

  // Item 14: device pairing controller — one per provider. Server events
  // reach it through the handle* listeners registered in the main socket
  // effect below.
  const [devicesController] = useState<DevicesController>(
    () =>
      new DevicesController({
        emit: (event, payload) => {
          (socketRef.current.emit as (name: string, body: unknown) => void)(event, payload);
        },
        exportKeySync: async () => JSON.stringify(await e2eeRef.current.exportState()),
        importKeySync: (state) => e2eeRef.current.importState(state),
        getUserId: () => stateRef.current.user?.userId ?? null,
        onLoginError: (reason) => showError(DEVICE_LOGIN_MESSAGES[reason]),
      }),
  );

  const connectIfNeeded = useCallback(() => {
    const socket = socketRef.current;
    if (!socket.connected) {
      socket.connect();
    }
  }, []);

  const ensureGroupCall = useCallback((): GroupCallController => {
    let controller = groupCallRef.current;
    if (controller === null) {
      controller = createGroupCallController({
        selfUserId: stateRef.current.user?.userId ?? '',
        // Item 13: username addresses pairwise SFU key envelopes; the
        // E2EE session encrypts them (undefined session = banner-only).
        selfUsername: stateRef.current.user?.username ?? '',
        e2ee: e2eeRef.current,
        emit: (event, payload) => {
          (socketRef.current.emit as (name: string, body: unknown) => void)(event, payload);
        },
        createPeerConnection,
        getUserMedia: () => getUserMedia(true, true),
        addTracks,
        onChange: (snapshot) => {
          const previous = groupCallSnapshotRef.current;
          groupCallSnapshotRef.current = snapshot;
          // Leaving the call wipes the in-call transcript (RAM-only by
          // construction; the reducer owns the wipe).
          if (previous.state !== 'idle' && snapshot.state === 'idle') {
            dispatch({ type: 'WIPE_GROUP_CALL_CHAT' });
          }
          setGroupCall(snapshot);
        },
        onError: showError,
      });
      groupCallRef.current = controller;
    }
    return controller;
  }, [showError]);

  const teardownGroupCall = useCallback(() => {
    groupCallRef.current?.dispose();
    groupCallRef.current = null;
    groupCallSnapshotRef.current = EMPTY_GROUP_CALL;
    setGroupCall(EMPTY_GROUP_CALL);
    dispatch({ type: 'WIPE_GROUP_CALL_CHAT' });
  }, []);

  const login = useCallback(
    (username: string, password: string, pin?: string) => {
      const credentials: LoginCredentials =
        pin !== undefined && pin.length > 0
          ? { mode: 'login', username, password, pin }
          : { mode: 'login', username, password };
      credentialsRef.current = credentials;
      connectIfNeeded();
      socketRef.current.emit(EVENTS.CLIENT.USER_LOGIN, buildLoginPayload(credentials));
    },
    [connectIfNeeded],
  );

  const register = useCallback(
    (username: string, password: string, pin?: string) => {
      const credentials: LoginCredentials =
        pin !== undefined && pin.length > 0
          ? { mode: 'login', username, password, pin }
          : { mode: 'login', username, password };
      credentialsRef.current = credentials;
      connectIfNeeded();
      socketRef.current.emit(EVENTS.CLIENT.USER_REGISTER, buildLoginPayload(credentials));
    },
    [connectIfNeeded],
  );

  const joinAsGuest = useCallback(
    (username: string) => {
      credentialsRef.current = { mode: 'guest', username };
      pendingGuestRef.current = username;
      connectIfNeeded();
      socketRef.current.emit(EVENTS.CLIENT.USER_JOIN, {
        username,
        deviceId: getDeviceId(),
        name: WEB_DEVICE_NAME,
      });
    },
    [connectIfNeeded],
  );

  const clearTypingTimers = useCallback(() => {
    for (const timer of typingTimersRef.current.values()) {
      clearTimeout(timer);
    }
    typingTimersRef.current.clear();
  }, []);

  const stopTyping = useCallback(() => {
    const current = typingRef.current;
    if (current.interval !== null) {
      clearInterval(current.interval);
      current.interval = null;
    }
    if (current.active && current.target !== null) {
      enqueueOp(noopOp);
      if (socketRef.current.connected) {
        socketRef.current.emit(EVENTS.CLIENT.TYPING_SEND, {
          ...scopePayload(current.target),
          active: false,
        });
      }
    }
    current.active = false;
    current.target = null;
  }, [enqueueOp]);

  const sendTyping = useCallback(
    (target: ConversationTarget) => {
      const current = typingRef.current;
      if (current.active) {
        if (current.target !== null && sameConversation(current.target, target)) return;
        // Conversation switched mid-burst: clear the previous indicator first.
        stopTyping();
      }
      current.active = true;
      current.target = target;
      enqueueOp(noopOp);
      if (socketRef.current.connected) {
        socketRef.current.emit(EVENTS.CLIENT.TYPING_SEND, {
          ...scopePayload(target),
          active: true,
        });
      }
      current.interval = setInterval(() => {
        const live = typingRef.current;
        if (!live.active || live.target === null) return;
        enqueueOp(noopOp);
        if (socketRef.current.connected) {
          socketRef.current.emit(EVENTS.CLIENT.TYPING_SEND, {
            ...scopePayload(live.target),
            active: true,
          });
        }
      }, TYPING_REPEAT_MS);
    },
    [enqueueOp, stopTyping],
  );

  const logout = useCallback(() => {
    credentialsRef.current = null;
    pendingGuestRef.current = null;
    // Item 14: logging out also drops the linked-device credential — the
    // next boot must show the auth screen instead of silently re-linking.
    clearLinkedDevice();
    mediaTokenRef.current = null;
    clearMediaCache();
    clearAvatarStore();
    if (errorTimerRef.current !== null) {
      clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
    stopTyping();
    clearTypingTimers();
    dispatch({ type: 'CLEAR_TYPING' });
    pendingOps.clear();
    pendingDecryptsRef.current.clear();
    lastReceiptRef.current = {};
    teardownGroupCall();
    // Item 14: revoke this socket's media token server-side BEFORE the
    // disconnect — otherwise the bearer stays valid for the full TTL.
    if (socketRef.current.connected) {
      socketRef.current.emit(EVENTS.CLIENT.AUTH_LOGOUT, {});
    }
    socketRef.current.disconnect();
    e2eeRef.current = new E2eeSession();
    e2eeRef.current.onKeyReady = handleKeyReady;
    dispatch({ type: 'LOGOUT' });
  }, [clearTypingTimers, handleKeyReady, pendingOps, stopTyping, teardownGroupCall]);

  // The main socket effect below registers listeners that must call the
  // freshest logout (its identity changes with its own deps).
  const logoutRef = useRef(logout);
  logoutRef.current = logout;

  // Highest timestamp of a message received from this peer (C2 upTo).
  const computeUpTo = useCallback((peer: string): number | undefined => {
    let max: number | undefined;
    for (const message of stateRef.current.messages) {
      if (message.isOwn || message.fromUsername !== peer) continue;
      if (max === undefined || message.timestamp > max) max = message.timestamp;
    }
    return max;
  }, []);

  const sendReadReceipt = useCallback(
    (peer: string, upTo: number) => {
      const socket = socketRef.current;
      if (!socket.connected) return;
      const last = lastReceiptRef.current[peer];
      if (last !== undefined && upTo <= last) return;
      lastReceiptRef.current[peer] = upTo;
      enqueueOp(noopOp);
      socket.emit(EVENTS.CLIENT.RECEIPT_READ, { to: peer, upTo });
    },
    [enqueueOp],
  );

  const setOpenConversation = useCallback(
    (target: ConversationTarget | null) => {
      dispatch({ type: 'OPEN_CONVERSATION', payload: target });
      if (target === null || target.kind !== 'dm' || !appIsFocused()) return;
      const upTo = computeUpTo(target.username);
      if (upTo !== undefined) sendReadReceipt(target.username, upTo);
    },
    [computeUpTo, sendReadReceipt],
  );

  const toggleReaction = useCallback(
    (target: ConversationTarget, targetId: string, emoji: string) => {
      const me = stateRef.current.user?.username;
      if (me === undefined) return;
      const current = stateRef.current.reactions[targetId]?.[emoji] ?? [];
      const active = !current.includes(me);
      enqueueOp(() =>
        dispatch({
          type: 'SET_REACTION',
          payload: { targetId, emoji, username: me, active: !active },
        }),
      );
      dispatch({ type: 'SET_REACTION', payload: { targetId, emoji, username: me, active } });
      socketRef.current.emit(EVENTS.CLIENT.MESSAGE_REACT, {
        ...scopePayload(target),
        targetId,
        emoji,
        active,
      });
    },
    [enqueueOp],
  );

  const findMessageById = useCallback(
    (targetId: string): DecryptedMessage | DecryptedGroupMessage | undefined => {
      return (
        stateRef.current.messages.find((m) => m.id === targetId) ??
        stateRef.current.groupMessages.find((m) => m.id === targetId)
      );
    },
    [],
  );

  const editMessage = useCallback(
    async (
      target: ConversationTarget,
      targetId: string,
      body: string,
      reply: ReplyRef | null,
    ): Promise<boolean> => {
      const original = findMessageById(targetId);
      if (
        original === undefined ||
        !original.isOwn ||
        original.media != null ||
        original.poll != null ||
        original.deleted
      ) {
        return false;
      }

      try {
        const envelope = wrapTextEnvelope(body, reply);
        const rollback = () =>
          dispatch({
            type: 'EDIT_MESSAGE',
            payload: {
              targetId,
              body: original.body,
              reply: original.reply,
              edited: original.edited,
            },
          });

        if (target.kind === 'dm') {
          const e2ee = e2eeRef.current;
          const ready = await e2ee.waitForSharedKey(target.username);
          if (!ready) {
            showError('Secure session not ready. Please try again.');
            return false;
          }
          const { ciphertext, iv } = await e2ee.encrypt(target.username, envelope);
          enqueueOp(rollback);
          dispatch({ type: 'EDIT_MESSAGE', payload: { targetId, body, reply, edited: true } });
          socketRef.current.emit(EVENTS.CLIENT.MESSAGE_EDIT, {
            to: target.username,
            targetId,
            ciphertext,
            iv,
          });
          return true;
        }

        const group = stateRef.current.groups.find((g) => g.groupId === target.groupId);
        if (group === undefined) return false;
        const e2ee = e2eeRef.current;
        const myUsername = stateRef.current.user?.username;
        const recipients = group.members.filter(
          (member) => member.username !== myUsername && e2ee.hasSharedKey(member.username),
        );
        if (recipients.length === 0) {
          showError('Secure session not ready. Please try again.');
          return false;
        }

        // One ciphertext decrypts with exactly one pairwise key, so each member
        // gets their own copy — the same key scheme a group send uses.
        const copies: { readonly ciphertext: string; readonly iv: string }[] = [];
        for (const member of recipients) {
          copies.push(await e2ee.encrypt(member.username, envelope));
        }
        enqueueOp(rollback);
        for (let i = 1; i < copies.length; i++) enqueueOp(noopOp);
        dispatch({ type: 'EDIT_MESSAGE', payload: { targetId, body, reply, edited: true } });
        for (const copy of copies) {
          socketRef.current.emit(EVENTS.CLIENT.MESSAGE_EDIT, {
            groupId: target.groupId,
            targetId,
            ciphertext: copy.ciphertext,
            iv: copy.iv,
          });
        }
        return true;
      } catch (error) {
        console.error('Failed to send message:', error);
        showError('Failed to send message. Please try again.');
        return false;
      }
    },
    [enqueueOp, findMessageById, showError],
  );

  const deleteMessage = useCallback(
    (target: ConversationTarget, targetId: string) => {
      const original = findMessageById(targetId);
      if (original === undefined || !original.isOwn || original.deleted) return;
      enqueueOp(() => dispatch({ type: 'DELETE_MESSAGE', payload: { targetId, deleted: false } }));
      dispatch({ type: 'DELETE_MESSAGE', payload: { targetId, deleted: true } });
      // Item 12.2: group deletes carry the declared author; the relay
      // cross-checks it against remembered authorship (own messages only).
      const from = stateRef.current.user?.username;
      socketRef.current.emit(EVENTS.CLIENT.MESSAGE_DELETE, {
        ...scopePayload(target),
        targetId,
        ...(target.kind === 'group' && from !== undefined ? { from } : {}),
      });
    },
    [enqueueOp, findMessageById],
  );

  const votePoll = useCallback(
    (target: ConversationTarget, pollId: string, ballot: PollBallot) => {
      const me = stateRef.current.user?.username;
      if (me === undefined) return;
      const message = findMessageById(pollId);
      if (message === undefined || message.poll === null || message.deleted) return;
      const mode = message.poll.mode ?? 'single';
      // Client-side caps the server cannot enforce (it never sees the
      // envelope): multi 1..n distinct, ranked = full permutation.
      if (!validateBallot(mode, message.poll.options.length, ballot)) return;
      if (stateRef.current.polls[pollId]?.closed === true) return;

      const previous = stateRef.current.polls[pollId]?.tallies[me];
      enqueueOp(() =>
        dispatch({
          type: 'SET_POLL_VOTE',
          payload: { pollId, username: me, ballot: previous ?? null },
        }),
      );
      dispatch({ type: 'SET_POLL_VOTE', payload: { pollId, username: me, ballot } });
      socketRef.current.emit(EVENTS.CLIENT.POLL_VOTE, {
        ...scopePayload(target),
        pollId,
        ...ballotToWire(mode, ballot),
      });
    },
    [enqueueOp, findMessageById],
  );

  const closePoll = useCallback(
    (target: ConversationTarget, pollId: string) => {
      const me = stateRef.current.user?.username;
      if (me === undefined) return;
      const message = findMessageById(pollId);
      // Closing is author-only on the client (B3) — the server relays blindly.
      if (message === undefined || message.poll === null || message.deleted) return;
      if (!message.isOwn || message.fromUsername !== me) return;
      if (stateRef.current.polls[pollId]?.closed === true) return;

      enqueueOp(() => dispatch({ type: 'SET_POLL_CLOSED', payload: { pollId, closed: false } }));
      dispatch({ type: 'SET_POLL_CLOSED', payload: { pollId, closed: true } });
      socketRef.current.emit(EVENTS.CLIENT.POLL_CLOSE, { ...scopePayload(target), pollId });
    },
    [enqueueOp, findMessageById],
  );

  const updateProfile = useCallback(
    (rawDisplayName: string, rawStatus: string) => {
      const me = stateRef.current.user;
      if (me === null) return;
      const validation = validateProfile(rawDisplayName, rawStatus);
      // The editor renders these inline; nothing to send when either fails.
      if (validation.nameError !== null || validation.statusError !== null) return;
      const previous = stateRef.current.profiles[me.username] ?? {
        displayName: me.username,
        status: '',
      };
      enqueueOp(() =>
        dispatch({
          type: 'SET_PROFILE',
          payload: { username: me.username, ...previous },
        }),
      );
      dispatch({
        type: 'SET_PROFILE',
        payload: {
          username: me.username,
          displayName: validation.displayName,
          status: validation.status,
        },
      });
      socketRef.current.emit(EVENTS.CLIENT.PROFILE_UPDATE, {
        displayName: validation.displayName,
        status: validation.status,
      });
    },
    [enqueueOp],
  );

  // Conversation timer in seconds driving every outgoing `exp` stamp (spec C):
  // groups read GroupInfo.disappearing, DMs the client-side timer map.
  // Privacy-only mode supplies the 24h default when no timer is set, so the
  // send path and the header menu always show one effective value.
  const timerSecondsFor = useCallback((target: ConversationTarget): number => {
    const snapshot = stateRef.current;
    return effectiveTimerSeconds(
      timerSecondsOf(snapshot.groups, snapshot.dmDisappearing, target),
      privacyOnlyRef.current,
    );
  }, []);

  const sendEncrypted = useCallback(
    async (toUsername: string, plaintext: string): Promise<boolean> => {
      if (toUsername === stateRef.current.user?.username) return false;
      try {
        const e2ee = e2eeRef.current;
        const ready = await e2ee.waitForSharedKey(toUsername);
        if (!ready) {
          showError('Secure session not ready. Please try again.');
          return false;
        }
        const { ciphertext, iv } = await e2ee.encrypt(toUsername, plaintext);
        enqueueOp(noopOp);
        socketRef.current.emit(EVENTS.CLIENT.MESSAGE_SEND, {
          id: crypto.randomUUID(),
          to: toUsername,
          ciphertext,
          iv,
        });
        return true;
      } catch (error) {
        console.error('Failed to send message:', error);
        showError('Failed to send message. Please try again.');
        return false;
      }
    },
    [enqueueOp, showError],
  );

  // Text sends always go out as a v2 envelope; media keeps its own descriptor.
  // A live conversation timer stamps `exp` at wrap time (spec C). `burnSeconds`
  // (item 15.1) stamps `burn` inside the envelope — server never sees it.
  const sendMessage = useCallback(
    (
      toUsername: string,
      body: string,
      reply?: ReplyRef | null,
      burnSeconds?: number,
    ): Promise<boolean> => {
      // Item 12.4: outbound DM to a blocked user is refused client-side.
      if (isBlocked(toUsername, stateRef.current.blocked)) {
        showError(`You blocked ${toUsername}. Unblock them in Settings to message again.`);
        return Promise.resolve(false);
      }
      const exp = expForTimer(timerSecondsFor({ kind: 'dm', username: toUsername }), Date.now());
      return sendEncrypted(toUsername, wrapTextEnvelope(body, reply ?? null, exp, burnSeconds));
    },
    [sendEncrypted, showError, timerSecondsFor],
  );

  const createGroup = useCallback(
    (
      name: string,
      members: readonly string[],
      description?: string,
      persistent?: boolean,
      topology?: CallTopology,
    ) => {
      socketRef.current.emit(
        EVENTS.CLIENT.GROUP_CREATE,
        buildGroupCreatePayload(name, members, description, persistent, topology),
      );
    },
    [],
  );

  // No optimistic apply for metadata: `group:updated` carries full state to
  // every member including the actor (spec A).
  const updateGroup = useCallback((groupId: string, name: string, description: string) => {
    if (!canSaveGroupEdit(name, description)) return;
    socketRef.current.emit(EVENTS.CLIENT.GROUP_UPDATE, {
      groupId,
      name: name.trim(),
      description,
    });
  }, []);

  // Item 15.2: self-destruct rules — same no-optimistic contract; the
  // `group:selfdestruct:changed` broadcast replaces both fields.
  const setGroupSelfDestruct = useCallback(
    (
      groupId: string,
      patch: { readonly destroyAt?: number | null; readonly idleDays?: number | null },
    ) => {
      socketRef.current.emit(EVENTS.CLIENT.GROUP_SELFDESTRUCT_SET, { groupId, ...patch });
    },
    [],
  );

  const addMember = useCallback((groupId: string, username: string) => {
    socketRef.current.emit(EVENTS.CLIENT.GROUP_MEMBER_ADD, { groupId, username });
  }, []);

  const removeMember = useCallback((groupId: string, username: string) => {
    socketRef.current.emit(EVENTS.CLIENT.GROUP_MEMBER_REMOVE, { groupId, username });
  }, []);

  const voteKick = useCallback((groupId: string, username: string) => {
    socketRef.current.emit(EVENTS.CLIENT.GROUP_KICK_VOTE, { groupId, username });
  }, []);

  // ── Audio settings + PTT/PTM (roadmap 8c) ──
  // Single place that mirrors mute state onto the live local audio tracks.
  const applyMuteToLocalStream = useCallback((muted: boolean) => {
    callMutedRef.current = muted;
    const stream = callLocalStreamRef.current;
    if (stream !== null) {
      for (const track of stream.getAudioTracks()) track.enabled = !muted;
    }
    setCallMutedState(muted);
  }, []);

  const toggleCallMute = useCallback(() => {
    const controller = pttRef.current;
    if (controller !== null) {
      // With PTT/PTM bound the toggle sets the baseline; the key adds to it.
      controller.toggleManualMuted();
      return;
    }
    applyMuteToLocalStream(!callMutedRef.current);
  }, [applyMuteToLocalStream]);

  // Persist, then push the change into a call that is already running.
  const setTheme = useCallback((next: 'dark' | 'light') => {
    setThemeState(next);
    try {
      localStorage.setItem('sk.theme', next);
    } catch {
      // Ignore.
    }
  }, []);

  // Privacy dial: one toggle switches the whole device between durable
  // default and ephemeral default. The ref mirror lets send-time helpers
  // read the value without re-binding.
  const setPrivacyOnly = useCallback((next: boolean) => {
    privacyOnlyRef.current = next;
    setPrivacyOnlyState(next);
    try {
      localStorage.setItem('sk.privacyMode', next ? '1' : '0');
    } catch {
      // Ignore.
    }
  }, []);

  const updateAudioSettings = useCallback((patch: Partial<AudioSettings>) => {
    const next = sanitizeAudioSettings({ ...audioSettingsRef.current, ...patch });
    audioSettingsRef.current = next;
    saveAudioSettings(next);
    setAudioSettings(next);
    const track = callLocalStreamRef.current?.getAudioTracks()[0];
    if (track !== undefined) {
      void track.applyConstraints(buildAudioConstraints(next)).catch(() => undefined);
    }
    const pc = callPcRef.current;
    if (pc !== null) void applyBitrateToConnection(pc, next.bitrate);
    applyStreamSink(callRemoteStreamRef.current, next.outputDeviceId);
    pttRef.current?.setBindings(next.pttKey, next.ptmKey);
  }, []);

  const teardownCallAudio = useCallback(() => {
    pttRef.current = null;
    applyMuteToLocalStream(false);
    callRemoteStreamRef.current = null;
    setCallRemoteStream(null);
    // Item 13: the whole 1:1 surface dies with the call — screen share
    // (abort: no camera re-acquire, the stream dies anyway), control state
    // and the local video state the floating window renders.
    callShareRef.current?.abort();
    setCallSharing(false);
    setCallPeerSharing(false);
    callCameraOffRef.current = false;
    setCallCameraOff(false);
    const local = callLocalStreamRef.current;
    if (local !== null) {
      for (const track of local.getTracks()) track.stop();
      callLocalStreamRef.current = null;
    }
    setCallLocalStream(null);
  }, [applyMuteToLocalStream]);

  // Focused-tab PTT/PTM: the browser only delivers key events to the active
  // tab, so these listeners exist only while a 1:1 call is live.
  useEffect(() => {
    if (state.callState !== 'calling' && state.callState !== 'connected') return;
    let created = pttRef.current;
    if (created === null) {
      created = createPttController({
        pttKey: audioSettingsRef.current.pttKey,
        ptmKey: audioSettingsRef.current.ptmKey,
        manualMuted: callMutedRef.current,
        onChange: (snapshot) => applyMuteToLocalStream(snapshot.muted),
      });
      pttRef.current = created;
    }
    const controller = created;
    applyMuteToLocalStream(controller.snapshot().muted);
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return;
      if (controller.keyDown(event.code, event.repeat)) event.preventDefault();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (controller.keyUp(event.code)) event.preventDefault();
    };
    const onBlur = () => controller.releaseAll();
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [state.callState, applyMuteToLocalStream]);

  const startCall = useCallback(
    async (peerUsername: string) => {
      dispatch({ type: 'SET_CALL_STATE', payload: { state: 'calling', peer: peerUsername } });
      try {
        const settings = audioSettingsRef.current;
        const stream = await getUserMedia(buildAudioConstraints(settings), true);
        callLocalStreamRef.current = stream;
        setCallLocalStream(stream);
        applyMuteToLocalStream(pttRef.current?.snapshot().muted ?? false);
        const pc = createPeerConnection({
          onIceCandidate: (c) => {
            socketRef.current.emit(EVENTS.CLIENT.CALL_ICE, {
              to: peerUsername,
              candidate: JSON.stringify(c),
            });
          },
          onTrack: (s) => {
            callRemoteStreamRef.current = s;
            setCallRemoteStream(s);
            applyStreamSink(s, audioSettingsRef.current.outputDeviceId);
          },
          onConnectionStateChange: (st) => {
            if (st === 'disconnected' || st === 'failed' || st === 'closed') {
              teardownCallAudio();
              dispatch({ type: 'SET_CALL_STATE', payload: { state: 'idle', peer: null } });
            }
          },
          // Item 13: peer's screen-share badge rides the sk-share channel.
          onShareState: (sharing) => setCallPeerSharing(sharing),
          shareState: () => callShareRef.current?.sharing ?? false,
        });
        addTracks(pc, stream);
        void applyBitrateToConnection(pc, settings.bitrate);
        callPcRef.current = pc;
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socketRef.current.emit(EVENTS.CLIENT.CALL_OFFER, {
          to: peerUsername,
          sdp: offer.sdp ?? '',
        });
      } catch {
        teardownCallAudio();
        dispatch({ type: 'SET_CALL_STATE', payload: { state: 'idle', peer: null } });
      }
    },
    [applyMuteToLocalStream, teardownCallAudio],
  );

  const acceptCall = useCallback(async () => {
    const peer = stateRef.current.callPeer;
    if (peer === null) return;
    const offerSdp = pendingOfferSdpRef.current;
    try {
      const settings = audioSettingsRef.current;
      const stream = await getUserMedia(buildAudioConstraints(settings), true);
      callLocalStreamRef.current = stream;
      setCallLocalStream(stream);
      applyMuteToLocalStream(pttRef.current?.snapshot().muted ?? false);
      const pc = createPeerConnection({
        onIceCandidate: (c) => {
          socketRef.current.emit(EVENTS.CLIENT.CALL_ICE, {
            to: peer,
            candidate: JSON.stringify(c),
          });
        },
        onTrack: (s) => {
          callRemoteStreamRef.current = s;
          setCallRemoteStream(s);
          applyStreamSink(s, audioSettingsRef.current.outputDeviceId);
        },
        onConnectionStateChange: (st) => {
          if (st === 'disconnected' || st === 'failed' || st === 'closed') {
            teardownCallAudio();
            dispatch({ type: 'SET_CALL_STATE', payload: { state: 'idle', peer: null } });
          }
        },
        // Item 13: peer's screen-share badge rides the sk-share channel.
        onShareState: (sharing) => setCallPeerSharing(sharing),
        shareState: () => callShareRef.current?.sharing ?? false,
      });
      addTracks(pc, stream);
      void applyBitrateToConnection(pc, settings.bitrate);
      callPcRef.current = pc;
      if (offerSdp) {
        await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: offerSdp }));
        for (const c of pendingIceRef.current) await pc.addIceCandidate(c);
        pendingIceRef.current = [];
      }
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socketRef.current.emit(EVENTS.CLIENT.CALL_ANSWER, { to: peer, sdp: answer.sdp ?? '' });
      dispatch({ type: 'SET_CALL_STATE', payload: { state: 'connected', peer } });
      // Item 13: redial list — pushed on call connect, RAM only.
      dispatch({ type: 'PUSH_RECENT_CALL', payload: { peer, at: Date.now() } });
    } catch {
      teardownCallAudio();
      dispatch({ type: 'SET_CALL_STATE', payload: { state: 'idle', peer: null } });
    }
  }, [applyMuteToLocalStream, teardownCallAudio]);

  const rejectCall = useCallback(() => {
    const peer = stateRef.current.callPeer;
    if (peer !== null) socketRef.current.emit(EVENTS.CLIENT.CALL_REJECT, { to: peer });
    if (callPcRef.current !== null) {
      callPcRef.current.close();
      callPcRef.current = null;
    }
    if (callLocalStreamRef.current !== null) {
      for (const t of callLocalStreamRef.current.getTracks()) t.stop();
      callLocalStreamRef.current = null;
    }
    teardownCallAudio();
    pendingOfferSdpRef.current = null;
    pendingIceRef.current = [];
    dispatch({ type: 'SET_CALL_STATE', payload: { state: 'idle', peer: null } });
  }, [teardownCallAudio]);

  const endCall = useCallback(() => {
    const peer = stateRef.current.callPeer;
    if (peer !== null) socketRef.current.emit(EVENTS.CLIENT.CALL_END, { to: peer });
    if (callPcRef.current !== null) {
      callPcRef.current.close();
      callPcRef.current = null;
    }
    if (callLocalStreamRef.current !== null) {
      for (const t of callLocalStreamRef.current.getTracks()) t.stop();
      callLocalStreamRef.current = null;
    }
    teardownCallAudio();
    pendingOfferSdpRef.current = null;
    pendingIceRef.current = [];
    dispatch({ type: 'SET_CALL_STATE', payload: { state: 'idle', peer: null } });
  }, [teardownCallAudio]);

  // ── Item 13: in-call chat, raise-hand, screen share (1:1) ──

  // The mesh share controller for the 1:1 call. Built lazily so its
  // closures read the refs live (the pc/stream change per call).
  const ensureCallShare = useCallback((): MeshShareController => {
    let controller = callShareRef.current;
    if (controller === null) {
      controller = createMeshShareController({
        targets: () => {
          const pc = callPcRef.current;
          if (pc === null) return [];
          const sender = pc.getSenders().find((candidate) => candidate.track?.kind === 'video');
          return sender !== undefined ? [sender] : [];
        },
        getDisplayMedia: () => navigator.mediaDevices.getDisplayMedia({ video: true }),
        acquireCamera: () => getUserMedia(false, true),
        currentLocalVideo: () => callLocalStreamRef.current?.getVideoTracks()[0] ?? null,
        onLocalStreamTrack: (next, previous) => {
          const stream = callLocalStreamRef.current;
          if (stream !== null) {
            if (previous !== null) stream.removeTrack(previous);
            if (next !== null) {
              // A re-acquired camera comes back enabled; respect a camera
              // the user turned off before sharing.
              next.enabled = !callCameraOffRef.current;
              stream.addTrack(next);
            }
            setCallLocalStream(stream);
          }
        },
        // The OS share bar can stop the share without going through us.
        // The badge rides the P2P `sk-share` channel: push every change so
        // the peer's tile updates mid-call (the channel re-sends the
        // snapshot when it opens).
        onSharingChange: (sharing) => {
          setCallSharing(sharing);
          const pc = callPcRef.current;
          if (pc !== null) sendShareState(pc, sharing);
        },
        onError: showError,
      });
      callShareRef.current = controller;
    }
    return controller;
  }, [showError]);

  const sendCallChat = useCallback(
    async (text: string): Promise<boolean> => {
      const peer = stateRef.current.callPeer;
      const self = stateRef.current.user?.username;
      if (peer === null || self === undefined || stateRef.current.callState === 'idle') {
        return false;
      }
      const clipped = clipCallChatText(text.trim());
      if (clipped.length === 0) return false;
      const encrypted = await encryptCallChatDm(e2eeRef.current, peer, clipped);
      if (encrypted === null) {
        showError('Secure session not ready. Please try again.');
        return false;
      }
      socketRef.current.emit(EVENTS.CLIENT.CALL_CHAT, { to: peer, ...encrypted });
      // Local append; the server's echo back to us is skipped in the
      // receive handler (the payload is encrypted to the peer, so we could
      // not decrypt our own copy anyway).
      dispatch({
        type: 'SET_CALL_CHAT',
        payload: {
          id: crypto.randomUUID(),
          fromUsername: self,
          text: clipped,
          at: Date.now(),
          self: true,
        },
      });
      return true;
    },
    [showError],
  );

  const sendGroupCallChat = useCallback(
    async (text: string): Promise<boolean> => {
      const groupId = groupCallSnapshotRef.current.groupId;
      const self = stateRef.current.user?.username;
      if (groupId === null || self === undefined) return false;
      const group = stateRef.current.groups.find((g) => g.groupId === groupId);
      if (group === undefined) return false;
      const clipped = clipCallChatText(text.trim());
      if (clipped.length === 0) return false;
      const ciphertexts = await encryptCallChatGroup(
        e2eeRef.current,
        self,
        group.members.map((member) => member.username),
        clipped,
      );
      if (ciphertexts === null) {
        showError('Secure session not ready. Please try again.');
        return false;
      }
      socketRef.current.emit(EVENTS.CLIENT.GROUP_CALL_CHAT, { groupId, ciphertexts });
      dispatch({
        type: 'SET_GROUP_CALL_CHAT',
        payload: {
          id: crypto.randomUUID(),
          fromUsername: self,
          text: clipped,
          at: Date.now(),
          self: true,
        },
      });
      return true;
    },
    [showError],
  );

  // 1:1 raise-hand is a pure relay (no server state); the server echoes
  // back to us, so the echo is the single source of truth for both sides.
  const toggleCallHand = useCallback(() => {
    const peer = stateRef.current.callPeer;
    if (peer === null || stateRef.current.callState !== 'connected') return;
    socketRef.current.emit(EVENTS.CLIENT.CALL_HAND, {
      to: peer,
      raised: !stateRef.current.callHand.self,
    });
  }, []);

  const toggleCallCamera = useCallback(() => {
    const stream = callLocalStreamRef.current;
    if (stream === null) return;
    const next = !callCameraOffRef.current;
    callCameraOffRef.current = next;
    setCallCameraOff(next);
    // While sharing the camera track is gone; the stop-share re-acquire
    // reads callCameraOffRef to restore the right enabled state.
    if (callShareRef.current?.sharing !== true) setStreamKindEnabled(stream, 'video', !next);
  }, []);

  const startCallShare = useCallback(async (): Promise<boolean> => {
    if (stateRef.current.callState !== 'connected') return false;
    const started = await ensureCallShare().start();
    setCallSharing(callShareRef.current?.sharing ?? false);
    return started;
  }, [ensureCallShare]);

  const stopCallShare = useCallback(async (): Promise<void> => {
    const controller = callShareRef.current;
    if (controller === null || !controller.sharing) return;
    await controller.stop();
    setCallSharing(controller.sharing);
  }, []);

  // Device hot-swap for the 1:1 call (decision 6): local replaceTrack, no
  // wire. Video swaps are refused while sharing — the screen track owns
  // the sender until the share stops.
  const setCallInputDevice = useCallback(
    async (kind: InputDeviceKind, deviceId: string): Promise<boolean> => {
      const pc = callPcRef.current;
      if (pc === null) return false;
      if (kind === 'video' && callShareRef.current?.sharing === true) return false;
      return swapInputDevice({
        pcs: [pc],
        localStream: callLocalStreamRef.current,
        kind,
        deviceId,
        wasEnabled: kind === 'audio' ? !callMutedRef.current : !callCameraOffRef.current,
      });
    },
    [],
  );

  // ── Item 13: group control-bar actions (state rides the snapshot) ──

  const toggleGroupMute = useCallback(() => {
    groupCallRef.current?.toggleMute();
  }, []);

  const toggleGroupCamera = useCallback(() => {
    groupCallRef.current?.toggleCamera();
  }, []);

  const toggleGroupShare = useCallback(async (): Promise<void> => {
    const controller = groupCallRef.current;
    if (controller === null) return;
    if (groupCallSnapshotRef.current.localSharing) await controller.stopShare();
    else await controller.startShare();
  }, []);

  const toggleGroupHand = useCallback(() => {
    const controller = groupCallRef.current;
    if (controller === null) return;
    const selfUserId = stateRef.current.user?.userId ?? '';
    const raised = groupCallSnapshotRef.current.hands[selfUserId] !== true;
    controller.setHand(raised);
  }, []);

  const setGroupInputDevice = useCallback(
    (kind: InputDeviceKind, deviceId: string): Promise<boolean> =>
      groupCallRef.current?.setInputDevice(kind, deviceId) ?? Promise.resolve(false),
    [],
  );

  const joinGroupCall = useCallback(
    (groupId: string) => {
      if (stateRef.current.callState !== 'idle') {
        showError('End your current call first.');
        return;
      }
      const group = stateRef.current.groups.find((g) => g.groupId === groupId);
      if (group === undefined) return;
      ensureGroupCall().join(groupId, group.topology);
    },
    [ensureGroupCall, showError],
  );

  const leaveGroupCall = useCallback(() => {
    groupCallRef.current?.leave();
  }, []);

  const setGroupTopology = useCallback((groupId: string, topology: CallTopology) => {
    socketRef.current.emit(EVENTS.CLIENT.GROUP_TOPOLOGY, { groupId, topology });
  }, []);

  const setGroupPersistent = useCallback((groupId: string, persistent: boolean) => {
    socketRef.current.emit(EVENTS.CLIENT.GROUP_PERSISTENT_SET, { groupId, persistent });
  }, []);

  const setNotifMuted = useCallback((muted: boolean) => {
    setNotifMutedState(muted);
    socketRef.current.emit(EVENTS.CLIENT.NOTIF_PREFS_SET, {
      conversationKey: 'global',
      muted,
      mentionOnly: false,
    });
  }, []);

  const loadGroupHistory = useCallback((groupId: string) => {
    socketRef.current.emit(EVENTS.CLIENT.GROUP_HISTORY, { groupId });
  }, []);

  const starMessage = useCallback(
    (messageId: string, conversationKey: string, starred: boolean) => {
      socketRef.current.emit(EVENTS.CLIENT.MESSAGE_STAR, { messageId, conversationKey, starred });
      setStarredIds((prev) => {
        const next = new Set(prev);
        if (starred) next.add(messageId);
        else next.delete(messageId);
        return next;
      });
    },
    [],
  );

  const loadStarred = useCallback(() => {
    socketRef.current.emit(EVENTS.CLIENT.STARRED_LIST, {});
  }, []);

  const promoteMember = useCallback((groupId: string, username: string) => {
    socketRef.current.emit(EVENTS.CLIENT.GROUP_MEMBER_PROMOTE, { groupId, username });
  }, []);

  const demoteMember = useCallback((groupId: string, username: string) => {
    socketRef.current.emit(EVENTS.CLIENT.GROUP_MEMBER_DEMOTE, { groupId, username });
  }, []);

  // ── Item 12.1: invite links and joins ──
  // The component generates the key, shows the link, and hands us only
  // the hash — plaintext never enters context state.
  const createInvite = useCallback(
    (
      groupId: string,
      keyHash: string,
      opts?: { expiresMs?: number; maxUses?: number; approval?: boolean },
    ) => {
      socketRef.current.emit(EVENTS.CLIENT.GROUP_INVITE_CREATE, {
        groupId,
        keyHash,
        ...(opts?.expiresMs !== undefined ? { expiresMs: opts.expiresMs } : {}),
        ...(opts?.maxUses !== undefined ? { maxUses: opts.maxUses } : {}),
        ...(opts?.approval !== undefined ? { approval: opts.approval } : {}),
      });
    },
    [],
  );

  const listInvites = useCallback((groupId: string) => {
    socketRef.current.emit(EVENTS.CLIENT.GROUP_INVITE_LIST, { groupId });
  }, []);

  const revokeInvite = useCallback((groupId: string, inviteId: string) => {
    socketRef.current.emit(EVENTS.CLIENT.GROUP_INVITE_REVOKE, { groupId, inviteId });
  }, []);

  const joinGroupViaLink = useCallback((room: string, keyHash: string) => {
    socketRef.current.emit(EVENTS.CLIENT.GROUP_JOIN, { room, keyHash });
  }, []);

  const loadJoinRequests = useCallback((groupId: string) => {
    socketRef.current.emit(EVENTS.CLIENT.GROUP_JOIN_REQUESTS, { groupId });
  }, []);

  const decideJoinRequest = useCallback((groupId: string, username: string, approve: boolean) => {
    socketRef.current.emit(EVENTS.CLIENT.GROUP_JOIN_DECIDE, { groupId, username, approve });
  }, []);

  // ── Item 12.2/12.3: fixed roles and the announce channel ──
  const setMemberRole = useCallback(
    (groupId: string, username: string, role: 'admin' | 'moderator' | 'member') => {
      socketRef.current.emit(EVENTS.CLIENT.GROUP_MEMBER_ROLE, { groupId, username, role });
    },
    [],
  );

  const setAnnounceOnly = useCallback((groupId: string, enabled: boolean) => {
    socketRef.current.emit(EVENTS.CLIENT.GROUP_ANNOUNCE_SET, { groupId, enabled });
  }, []);

  // ── Item 12.4: hashed abuse report + device-local block list ──
  const sendReport = useCallback((report: ReportSendPayload) => {
    socketRef.current.emit(EVENTS.CLIENT.REPORT_SEND, report);
  }, []);

  const blockUser = useCallback((username: string) => {
    const next = addBlocked(username);
    if (next !== null) dispatch({ type: 'SET_BLOCKED', payload: next });
  }, []);

  const unblockUser = useCallback((username: string) => {
    const next = removeBlocked(username);
    if (next !== null) dispatch({ type: 'SET_BLOCKED', payload: next });
  }, []);

  const redactMessage = useCallback(
    (target: ConversationTarget, targetId: string) => {
      // Optimistic apply mirrors deleteMessage: the UI redacts instantly and
      // rolls back if the relay rejects (the server also echoes MESSAGE_DELETED
      // back to the actor, but the handler is idempotent on `deleted`).
      enqueueOp(() => dispatch({ type: 'DELETE_MESSAGE', payload: { targetId, deleted: false } }));
      dispatch({ type: 'DELETE_MESSAGE', payload: { targetId, deleted: true } });
      socketRef.current.emit(EVENTS.CLIENT.MESSAGE_REDACT, {
        ...scopePayload(target),
        targetId,
      });
    },
    [enqueueOp],
  );

  // ── Item 15.1: burn-on-read countdowns ──
  // Deadlines live in a ref map keyed by message id so re-renders and
  // remounts never restart the clock: the timer starts on the message's
  // first render and fires exactly once. At expiry the local copy redacts
  // and the existing message:redact event syncs the peer (tombstone +
  // live broadcast).
  const burnTimersRef = useRef(
    new Map<
      string,
      { readonly timer: ReturnType<typeof setTimeout>; readonly target: ConversationTarget }
    >(),
  );

  const startBurnCountdown = useCallback(
    (target: ConversationTarget, messageId: string, seconds: number) => {
      const map = burnTimersRef.current;
      if (map.has(messageId)) return;
      const timer = setTimeout(() => {
        map.delete(messageId);
        const snapshot = stateRef.current;
        const hit =
          snapshot.messages.find((m) => m.id === messageId) ??
          snapshot.groupMessages.find((m) => m.id === messageId);
        // Already gone (tombstoned by the peer or purged) → nothing to burn.
        if (hit === undefined || hit.deleted) return;
        redactMessage(target, messageId);
      }, seconds * 1000);
      map.set(messageId, { timer, target });
    },
    [redactMessage],
  );

  // Drop every pending burn timer when the provider unmounts (logout /
  // teardown): a stale timer must never redact after the session is gone.
  useEffect(
    () => () => {
      const map = burnTimersRef.current;
      for (const entry of map.values()) clearTimeout(entry.timer);
      map.clear();
    },
    [],
  );

  // Optimistic pin/unpin (spec B): apply locally, roll back if the server
  // rejects with message_rejected. A pin never leaves the client when the
  // target is missing or tombstoned.
  const sendPin = useCallback(
    (target: ConversationTarget, targetId: string, pinned: boolean) => {
      const key = conversationKeyFor(target);
      const snapshot = stateRef.current;
      if (
        pinned &&
        pinTargetState(key, targetId, snapshot.messages, snapshot.groupMessages) !== 'present'
      ) {
        return;
      }
      const previous = snapshot.pins[key];
      enqueueOp(() => dispatch({ type: 'SET_PIN', payload: { key, targetId: previous ?? null } }));
      dispatch({ type: 'SET_PIN', payload: { key, targetId: pinned ? targetId : null } });
      socketRef.current.emit(EVENTS.CLIENT.MESSAGE_PIN, {
        ...scopePayload(target),
        targetId,
        pinned,
      });
    },
    [enqueueOp],
  );

  const getSafetyNumber = useCallback(async (peerUsername: string): Promise<string | null> => {
    return e2eeRef.current.getSafetyNumber(peerUsername);
  }, []);

  // Timer change (spec C): preset-guarded, optimistic, rollback on rejection.
  const setDisappearing = useCallback(
    (target: ConversationTarget, seconds: number) => {
      if (!isPresetSeconds(seconds)) return;
      const key = conversationKeyFor(target);
      // Rollback restores the stored base value, never the privacy-mode
      // effective default (otherwise turning privacy mode off later would
      // leave a phantom explicit timer behind).
      const snapshot = stateRef.current;
      const previous = timerSecondsOf(snapshot.groups, snapshot.dmDisappearing, target);
      if (previous === seconds) return;
      enqueueOp(() => dispatch({ type: 'SET_DISAPPEARING', payload: { key, seconds: previous } }));
      dispatch({ type: 'SET_DISAPPEARING', payload: { key, seconds } });
      socketRef.current.emit(EVENTS.CLIENT.DISAPPEARING_SET, {
        ...scopePayload(target),
        seconds,
      });
    },
    [enqueueOp],
  );

  // One sweep of the expiry timer; exported so tests can drive it with a
  // fake clock instead of waiting for the interval (spec C).
  const purgeExpiredNow = useCallback((nowMs: number = Date.now()) => {
    dispatch({ type: 'PURGE_EXPIRED', payload: { nowMs } });
  }, []);

  const sendGroupEncrypted = useCallback(
    // `groupOverride` carries the freshest member list (a GROUP_CREATED
    // event arrives before the reducer's state lands in stateRef).
    async (groupId: string, plaintext: string, groupOverride?: GroupInfo): Promise<boolean> => {
      const currentUser = stateRef.current.user;
      const group = groupOverride ?? stateRef.current.groups.find((g) => g.groupId === groupId);
      if (currentUser === null || group === undefined) return false;

      try {
        const e2ee = e2eeRef.current;
        // Ensure we can decrypt our own echoed group message.
        await e2ee.ensureSelfKey(currentUser.username);

        const ciphertexts: {
          readonly to: string;
          readonly ciphertext: string;
          readonly iv: string;
        }[] = [];
        for (const member of group.members) {
          if (!e2ee.hasSharedKey(member.username)) continue;
          try {
            const { ciphertext, iv } = await e2ee.encrypt(member.username, plaintext);
            ciphertexts.push({ to: member.username, ciphertext, iv });
          } catch {
            if (member.username === currentUser.username) {
              showError('Failed to encrypt group message. Please try again.');
              return false;
            }
          }
        }

        if (ciphertexts.length === 0) {
          showError('Secure session not ready. Please try again.');
          return false;
        }

        enqueueOp(noopOp);
        socketRef.current.emit(EVENTS.CLIENT.GROUP_MESSAGE_SEND, {
          id: crypto.randomUUID(),
          groupId,
          ciphertexts,
        });
        return true;
      } catch (error) {
        console.error('Failed to send message:', error);
        showError('Failed to send message. Please try again.');
        return false;
      }
    },
    [enqueueOp, showError],
  );

  const sendGroupMessage = useCallback(
    (groupId: string, body: string, reply?: ReplyRef | null): Promise<boolean> => {
      const exp = expForTimer(timerSecondsFor({ kind: 'group', groupId }), Date.now());
      return sendGroupEncrypted(groupId, wrapTextEnvelope(body, reply ?? null, exp));
    },
    [sendGroupEncrypted, timerSecondsFor],
  );

  // Media descriptors are serialized as-is, so `exp` rides along as one more
  // top-level field the parser reads (spec C: every wrap gains `exp`).
  // Uploads every file (sequential — the server rate-limits writes) and
  // assembles the envelope: the first descriptor is primary, the rest ride
  // in `al`, the optional caption in `cap` — all inside the ciphertext.
  // Group targets attach a `?room=` claim; DMs stay unattributed (11.4).
  const prepareMediaEnvelope = useCallback(
    async (
      files: readonly File[],
      target: ConversationTarget,
      options?: {
        readonly durationSeconds?: number | undefined;
        readonly caption?: string | undefined;
      },
    ): Promise<string | null> => {
      try {
        const room = target.kind === 'group' ? target.groupId : undefined;
        const descriptors: MediaDescriptor[] = [];
        for (const file of files) {
          descriptors.push(
            await prepareAndUpload(file, mediaTokenRef.current ?? '', {
              durationSeconds: options?.durationSeconds,
              room,
            }),
          );
        }
        const primary = descriptors[0];
        if (primary === undefined) return null;
        const extras = descriptors.slice(1);
        const caption = options?.caption?.trim();
        const exp = expForTimer(timerSecondsFor(target), Date.now());
        const envelope: Record<string, unknown> = { ...primary };
        if (caption !== undefined && caption.length > 0) {
          envelope['cap'] = caption.slice(0, CONSTANTS.MAX_CAPTION_LENGTH);
        }
        if (extras.length > 0) envelope['al'] = extras;
        if (exp !== undefined) envelope['exp'] = exp;
        return JSON.stringify(envelope);
      } catch (error) {
        showError(error instanceof MediaError ? error.message : 'Upload failed. Please try again.');
        return null;
      }
    },
    [showError, timerSecondsFor],
  );

  const sendMediaMessage = useCallback(
    async (toUsername: string, file: File, durationSeconds?: number): Promise<boolean> => {
      const envelope = await prepareMediaEnvelope(
        [file],
        { kind: 'dm', username: toUsername },
        { durationSeconds },
      );
      if (envelope === null) return false;
      // Media descriptors stay unwrapped — the parser branches on t first.
      return sendEncrypted(toUsername, envelope);
    },
    [prepareMediaEnvelope, sendEncrypted],
  );

  const sendGroupMediaMessage = useCallback(
    async (groupId: string, file: File, durationSeconds?: number): Promise<boolean> => {
      const envelope = await prepareMediaEnvelope(
        [file],
        { kind: 'group', groupId },
        {
          durationSeconds,
        },
      );
      if (envelope === null) return false;
      return sendGroupEncrypted(groupId, envelope);
    },
    [prepareMediaEnvelope, sendGroupEncrypted],
  );

  // Composer path (item 11.1): 1–10 files with an optional caption.
  const sendMediaFiles = useCallback(
    async (
      files: readonly File[],
      target: ConversationTarget,
      caption?: string,
    ): Promise<boolean> => {
      if (files.length === 0 || files.length > CONSTANTS.MAX_ALBUM_ATTACHMENTS) {
        showError(`You can attach up to ${CONSTANTS.MAX_ALBUM_ATTACHMENTS} files.`);
        return false;
      }
      const envelope = await prepareMediaEnvelope(files, target, { caption });
      if (envelope === null) return false;
      if (target.kind === 'dm') return sendEncrypted(target.username, envelope);
      return sendGroupEncrypted(target.groupId, envelope);
    },
    [prepareMediaEnvelope, sendEncrypted, sendGroupEncrypted, showError],
  );

  // Polls ride the normal message:send path; only the envelope shape differs.
  const sendPollMessage = useCallback(
    (
      toUsername: string,
      question: string,
      options: readonly string[],
      mode: PollMode = 'single',
      correct?: readonly number[] | null,
    ): Promise<boolean> => {
      const exp = expForTimer(timerSecondsFor({ kind: 'dm', username: toUsername }), Date.now());
      const envelope = wrapPollEnvelope(question, options, exp, mode, correct);
      if (envelope === null) return Promise.resolve(false);
      return sendEncrypted(toUsername, envelope);
    },
    [sendEncrypted, timerSecondsFor],
  );

  const sendGroupPollMessage = useCallback(
    (
      groupId: string,
      question: string,
      options: readonly string[],
      mode: PollMode = 'single',
      correct?: readonly number[] | null,
    ): Promise<boolean> => {
      const exp = expForTimer(timerSecondsFor({ kind: 'group', groupId }), Date.now());
      const envelope = wrapPollEnvelope(question, options, exp, mode, correct);
      if (envelope === null) return Promise.resolve(false);
      return sendGroupEncrypted(groupId, envelope);
    },
    [sendGroupEncrypted, timerSecondsFor],
  );

  // ── E2EE avatars (item 10.1) ────────────────────────────────────────
  // Announce to every established DM peer and every group; the server only
  // relays ciphertext. Also pushed on key-ready and group membership
  // (spec: set/clear, key exchange completion, member join).
  const announceAvatar = useCallback(
    async (entry: AvatarEntry): Promise<void> => {
      const snapshot = stateRef.current;
      const me = snapshot.user?.username;
      if (me === undefined) return;
      const envelope = wrapAvatarEnvelope(entry);
      const e2ee = e2eeRef.current;
      const peers = new Set<string>();
      for (const user of snapshot.users) {
        if (user.username !== me) peers.add(user.username);
      }
      for (const name of snapshot.directory) {
        if (name !== me) peers.add(name);
      }
      for (const peer of peers) {
        // Only established sessions: users we never key-exchanged with
        // keep the letter placeholder (documented limitation).
        if (!e2ee.hasSharedKey(peer)) continue;
        await sendEncrypted(peer, envelope);
      }
      for (const group of snapshot.groups) {
        await sendGroupEncrypted(group.groupId, envelope);
      }
    },
    [sendEncrypted, sendGroupEncrypted],
  );

  // The refs (declared with the key-ready handler above) are bound here so
  // the early handlers can call the avatar pushes without a cycle.
  const announceAvatarToPeer = useCallback(
    (peerUsername: string): void => {
      const me = stateRef.current.user?.username;
      const entry = me !== undefined ? getAvatar(me) : undefined;
      if (entry === undefined) return;
      if (!e2eeRef.current.hasSharedKey(peerUsername)) return;
      void sendEncrypted(peerUsername, wrapAvatarEnvelope(entry));
    },
    [sendEncrypted],
  );

  const announceAvatarToGroup = useCallback(
    (group: GroupInfo): void => {
      const me = stateRef.current.user?.username;
      const entry = me !== undefined ? getAvatar(me) : undefined;
      if (entry === undefined) return;
      if (!group.members.some((member) => member.username === me)) return;
      void sendGroupEncrypted(group.groupId, wrapAvatarEnvelope(entry), group);
    },
    [sendGroupEncrypted],
  );
  announceToPeerRef.current = announceAvatarToPeer;
  announceToGroupRef.current = announceAvatarToGroup;

  const setAvatar = useCallback(
    async (file: File): Promise<void> => {
      const me = stateRef.current.user?.username;
      const token = mediaTokenRef.current;
      if (me === undefined || token === null) {
        showError('Not connected. Please try again.');
        return;
      }
      try {
        const bytes = await prepareAvatar(file);
        const encrypted = await encryptAvatar(bytes);
        const fileId = crypto.randomUUID();
        await uploadAvatar(fileId, encrypted.ciphertext, token);
        const entry: AvatarEntry = {
          f: fileId,
          k: encrypted.key,
          i: encrypted.iv,
          s: encrypted.sha256,
          ts: Date.now(),
        };
        // Own mapping first so the avatar renders immediately; the server
        // echo (step 7 of the spec) is idempotent, same ts.
        putAvatar(me, entry);
        await announceAvatar(entry);
      } catch (error) {
        showError(error instanceof MediaError ? error.message : 'Upload failed. Please try again.');
      }
    },
    [announceAvatar, showError],
  );

  const removeAvatar = useCallback(async (): Promise<void> => {
    const me = stateRef.current.user?.username;
    if (me === undefined) return;
    // f: '' is the clear announcement; peers drop their mapping (last-wins
    // by ts still applies on their side).
    const entry: AvatarEntry = { f: '', k: '', i: '', s: '', ts: Date.now() };
    putAvatar(me, entry);
    await announceAvatar(entry);
  }, [announceAvatar]);

  useEffect(() => {
    const socket = socketRef.current;

    const sendPublicKeyTo = (to: string) => {
      e2eeRef.current.getPublicKey().then(
        async (publicKey) => {
          const mlkemPublicKey = await e2eeRef.current.getPqPublicKey();
          socket.emit(EVENTS.CLIENT.E2EE_PUBLIC_KEY, { to, publicKey, mlkemPublicKey });
        },
        () => {},
      );
    };

    const knownUsernames = (): string[] => {
      const snapshot = stateRef.current;
      const names = new Set(snapshot.directory);
      for (const active of snapshot.users) names.add(active.username);
      if (snapshot.user !== null) names.add(snapshot.user.username);
      return Array.from(names);
    };

    const noteIncomingDm = (msg: PrivateMessage, built: DecryptedMessage, isOwn: boolean) => {
      if (isOwn) return;
      const snapshot = stateRef.current;
      const open = snapshot.openConversation;
      const isOpen = open !== null && open.kind === 'dm' && open.username === msg.fromUsername;
      const mention =
        !built.decryptionFailed &&
        built.poll === null &&
        snapshot.user !== null &&
        mentionsMe(built.body, knownUsernames(), snapshot.user.username, false);
      // Unread: count when the DM is closed or the window is in the back
      // ground; a mention of me always counts (C7).
      if (mention || !isOpen || !appIsFocused()) {
        dispatch({
          type: 'INCREMENT_UNREAD',
          payload: { key: `dm:${msg.fromUsername}`, mention },
        });
      }
      if (isOpen && appIsFocused()) {
        const upTo = computeUpTo(msg.fromUsername);
        sendReadReceipt(msg.fromUsername, Math.max(upTo ?? 0, msg.timestamp));
      }
    };

    const noteIncomingGroup = (groupId: string, built: DecryptedGroupMessage, isOwn: boolean) => {
      if (isOwn) return;
      const snapshot = stateRef.current;
      const open = snapshot.openConversation;
      const isOpen = open !== null && open.kind === 'group' && open.groupId === groupId;
      const mention =
        !built.decryptionFailed &&
        built.poll === null &&
        snapshot.user !== null &&
        mentionsMe(built.body, knownUsernames(), snapshot.user.username, true);
      if (mention || !isOpen || !appIsFocused()) {
        dispatch({ type: 'INCREMENT_UNREAD', payload: { key: `group:${groupId}`, mention } });
      }
    };

    const handleConnect = () => {
      dispatch({ type: 'SET_CONNECTION_STATUS', payload: 'connected' });

      const credentials = credentialsRef.current;
      if (credentials !== null) {
        // Re-authenticate so the server can reattach the existing session.
        // (First-time auth emits its own payload; wait for it.)
        if (stateRef.current.user === null) return;
        if (credentials.mode === 'guest') {
          pendingGuestRef.current = credentials.username;
          socket.emit(EVENTS.CLIENT.USER_JOIN, {
            username: credentials.username,
            deviceId: getDeviceId(),
            name: WEB_DEVICE_NAME,
          });
        } else {
          socket.emit(EVENTS.CLIENT.USER_LOGIN, buildLoginPayload(credentials));
        }
        return;
      }

      // Item 14: an already-linked browser re-authenticates with its device
      // signature — first boot and every reconnect alike.
      const linked = loadLinkedDevice();
      if (linked !== null) {
        void buildDeviceLoginPayload(linked, Date.now()).then(
          (payload) => {
            if (socket.connected) socket.emit(EVENTS.CLIENT.DEVICE_LOGIN, payload);
          },
          () => {},
        );
      }
    };

    const handleDisconnect = () => {
      mediaTokenRef.current = null;
      clearMediaCache();
      // Indicators can't survive a dead socket; drop local typing state too.
      stopTyping();
      clearTypingTimers();
      dispatch({ type: 'CLEAR_TYPING' });
      // The server drops our roster entry on disconnect, so tear down every
      // peer connection and the local capture locally as well.
      teardownGroupCall();
      dispatch({ type: 'SET_CONNECTION_STATUS', payload: 'disconnected' });
    };

    const handleConnectError = () => {
      dispatch({ type: 'SET_CONNECTION_STATUS', payload: 'disconnected' });
    };

    const handleReconnectAttempt = () => {
      dispatch({ type: 'SET_CONNECTION_STATUS', payload: 'connecting' });
    };

    const handleWindowFocus = () => {
      const open = stateRef.current.openConversation;
      if (open === null) return;
      dispatch({ type: 'CLEAR_UNREAD', payload: conversationKeyFor(open) });
      if (open.kind === 'dm' && appIsFocused()) {
        const upTo = computeUpTo(open.username);
        if (upTo !== undefined) sendReadReceipt(open.username, upTo);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        handleWindowFocus();
      } else {
        // App backgrounded → typing active:false (C1).
        stopTyping();
      }
    };

    const handlePageHide = () => {
      stopTyping();
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    socket.io.on('reconnect_attempt', handleReconnectAttempt);
    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);

    socket.on(EVENTS.SERVER.MEDIA_TOKEN, (payload) => {
      mediaTokenRef.current = payload.token;
    });

    socket.on(EVENTS.SERVER.LOGIN_SUCCESS, (result) => {
      if (result.kind === 'login_success') {
        pendingGuestRef.current = null;
        dispatch({
          type: 'SET_USER',
          payload: { userId: result.userId, username: result.username, isGuest: false },
        });
      }
    });

    socket.on(EVENTS.SERVER.LOGIN_ERROR, (result) => {
      if (result.kind === 'login_error') {
        showError(friendlyReason(result.reason));
      }
    });

    socket.on(EVENTS.SERVER.REGISTER_SUCCESS, (result) => {
      if (result.kind === 'register_success') {
        pendingGuestRef.current = null;
        dispatch({
          type: 'SET_USER',
          payload: { userId: result.userId, username: result.username, isGuest: false },
        });
      }
    });

    socket.on(EVENTS.SERVER.REGISTER_ERROR, (result) => {
      if (result.kind === 'register_error') {
        showError(friendlyReason(result.reason));
      }
    });

    socket.on(EVENTS.SERVER.USER_JOINED, (user) => {
      if (pendingGuestRef.current !== null && user.username === pendingGuestRef.current) {
        pendingGuestRef.current = null;
        dispatch({
          type: 'SET_USER',
          payload: { userId: user.userId, username: user.username, isGuest: true },
        });
      }
      dispatch({ type: 'ADD_USER', payload: user });
      dispatch({ type: 'ADD_DIRECTORY_USER', payload: user.username });
      dispatch({
        type: 'SET_PROFILE',
        payload: {
          username: user.username,
          displayName: user.displayName ?? user.username,
          status: user.status ?? '',
        },
      });

      // Our own key is derived locally when needed (see ensureSelfKey).
      if (user.username === stateRef.current.user?.username) return;
      // A rejoining peer may have a fresh keypair; drop any stale shared key so
      // sends wait for the new exchange instead of using an unusable key.
      e2eeRef.current.forgetSharedKey(user.username);
      sendPublicKeyTo(user.username);
    });

    socket.on(EVENTS.SERVER.USER_LEFT, (data) => {
      dispatch({ type: 'REMOVE_USER', payload: data.userId });
    });

    socket.on(EVENTS.SERVER.ACTIVE_USERS, (users) => {
      dispatch({ type: 'SET_USERS', payload: users });
      dispatch({
        type: 'SET_PROFILES',
        payload: users.map((u) => ({
          username: u.username,
          displayName: u.displayName ?? u.username,
          status: u.status ?? '',
        })),
      });
      // Include ourselves: the server relays the key back to our own room,
      // which gives us the self shared key used to decrypt our own group echoes.
      e2eeRef.current.getPublicKey().then(
        async (publicKey) => {
          const mlkemPublicKey = await e2eeRef.current.getPqPublicKey();
          for (const user of users) {
            socket.emit(EVENTS.CLIENT.E2EE_PUBLIC_KEY, {
              to: user.username,
              publicKey,
              mlkemPublicKey,
            });
          }
        },
        () => {},
      );
    });

    socket.on(EVENTS.SERVER.PRESENCE_UPDATE, (payload) => {
      dispatch({ type: 'UPDATE_PRESENCE', payload });
    });

    socket.on(EVENTS.SERVER.ACTIVE_GROUPS, (groups) => {
      // The server re-sent active tallies right after this snapshot.
      dispatch({ type: 'SET_KICK_TALLIES', payload: [] });
      dispatch({ type: 'SET_GROUPS', payload: groups });
      const memberProfiles = groups.flatMap((group) =>
        group.members
          .filter((member) => member.displayName !== undefined || member.status !== undefined)
          .map((member) => ({
            username: member.username,
            displayName: member.displayName ?? member.username,
            status: member.status ?? '',
          })),
      );
      if (memberProfiles.length > 0) {
        dispatch({ type: 'SET_PROFILES', payload: memberProfiles });
      }
    });

    socket.on(EVENTS.SERVER.E2EE_PUBLIC_KEY, (data) => {
      // Protocol v1 needs our username for the initiator comparison
      // (ownUsername < peerUsername ⇒ we encapsulate).
      const own = stateRef.current.user?.username;
      if (own !== undefined) e2eeRef.current.setOwnUsername(own);
      e2eeRef.current.deriveSharedSecret(data.fromUsername, data.publicKey).catch(() => {});
      if (data.mlkemPublicKey !== undefined) {
        // Register the ciphertext sender before handling the peer's PQ key so
        // an encapsulation started here can always reach the wire.
        e2eeRef.current.registerMlkemCtSender(data.fromUsername, (ct) => {
          const b64 = btoa(String.fromCharCode(...ct));
          socketRef.current.emit(EVENTS.CLIENT.E2EE_MLKEM_CT, {
            to: data.fromUsername,
            ciphertext: b64,
          });
        });
        e2eeRef.current
          .handlePeerPqPublicKey(data.fromUsername, data.mlkemPublicKey)
          .catch(() => {});
      }
    });

    socket.on(EVENTS.SERVER.E2EE_MLKEM_CT, (data: { fromUsername: string; ciphertext: string }) => {
      const own = stateRef.current.user?.username;
      if (own !== undefined) e2eeRef.current.setOwnUsername(own);
      e2eeRef.current.handleMlkemCiphertext(data.fromUsername, data.ciphertext).catch(() => {});
    });

    socket.on(EVENTS.SERVER.PRIVATE_MESSAGE, (msg) => {
      const isOwn = msg.from === stateRef.current.user?.userId;
      // Item 12.4: inbound DM from a blocked user drops before any decrypt
      // work — never stored, no badge, no notification.
      if (!isOwn && isBlocked(msg.fromUsername, stateRef.current.blocked)) return;
      // Our own echoed message is encrypted with the recipient's shared key,
      // not with our self key.
      const decryptWith = isOwn ? msg.toUsername : msg.fromUsername;
      e2eeRef.current.decrypt(decryptWith, msg.ciphertext, msg.iv).then(
        (plaintext) => {
          // Avatar envelopes are diverted into the local mapping: never a
          // bubble, never unread, never a notification (item 10.1).
          if (ingestAvatarEnvelope(plaintext, msg.fromUsername)) return;
          const built = buildDecryptedMessage(msg, plaintext, false, isOwn);
          // exp <= now at ingestion drops the message entirely (spec C).
          if (!shouldStoreAtIngestion(built.expiresAt, Date.now())) return;
          dispatch({ type: 'ADD_MESSAGE', payload: built });
          noteIncomingDm(msg, built, isOwn);
        },
        (error) => {
          // Keep the ciphertext: a flushed offline message may beat the key
          // exchange, and a late hybrid key can still open it.
          const noKey = error instanceof Error && error.message.startsWith('No shared key');
          const built = buildDecryptedMessage(
            msg,
            noKey ? '[Encrypted]' : '[Decryption failed]',
            true,
            isOwn,
          );
          if (!shouldStoreAtIngestion(built.expiresAt, Date.now())) return;
          pendingDecryptsRef.current.set(msg.id, { msg, isOwn, decryptWith });
          dispatch({ type: 'ADD_MESSAGE', payload: built });
          noteIncomingDm(msg, built, isOwn);
        },
      );
    });

    socket.on(EVENTS.SERVER.GROUP_CREATED, (group) => {
      // Membership changed (create or join): push our avatar once so fresh
      // members receive it (item 10.1); every member does the same.
      const previous = stateRef.current.groups.find((g) => g.groupId === group.groupId);
      const membershipChanged =
        previous === undefined || previous.members.length !== group.members.length;
      dispatch({ type: 'ADD_GROUP', payload: group });
      if (membershipChanged) announceToGroupRef.current?.(group);
      const memberProfiles = group.members
        .filter((member) => member.displayName !== undefined || member.status !== undefined)
        .map((member) => ({
          username: member.username,
          displayName: member.displayName ?? member.username,
          status: member.status ?? '',
        }));
      if (memberProfiles.length > 0) {
        dispatch({ type: 'SET_PROFILES', payload: memberProfiles });
      }
    });

    socket.on(EVENTS.SERVER.GROUP_CREATED_ERROR, (data) => {
      showError(data.message);
    });

    socket.on(EVENTS.SERVER.USERS_DIRECTORY, (usernames) => {
      dispatch({ type: 'SET_DIRECTORY', payload: usernames });
    });

    socket.on(EVENTS.SERVER.GROUP_MEMBER_REMOVED, (payload) => {
      // Capture the name before dropping the group — the toast needs it afterwards.
      const group = stateRef.current.groups.find((g) => g.groupId === payload.groupId);
      const name = group?.name;
      dispatch({ type: 'REMOVE_GROUP', payload: payload.groupId });
      if (payload.username === stateRef.current.user?.username) {
        showError(
          payload.reason === 'kicked'
            ? `You were voted out of ${name ?? 'the group'}.`
            : `You were removed from ${name ?? 'the group'}.`,
        );
      }
    });

    // Item 15.2: full-state rule apply (actor included) — no optimistic
    // update, the broadcast carries both fields together.
    socket.on(EVENTS.SERVER.GROUP_SELFDESTRUCT_CHANGED, (payload) => {
      dispatch({ type: 'APPLY_SELFDESTRUCT', payload });
    });

    // The sweeper purged the room: drop it everywhere and say why.
    socket.on(EVENTS.SERVER.GROUP_DELETED, (payload) => {
      const group = stateRef.current.groups.find((g) => g.groupId === payload.groupId);
      const name = group?.name;
      dispatch({ type: 'PURGE_GROUP', payload: payload.groupId });
      showError(`${name ?? 'The room'} has self-destructed.`);
    });

    socket.on(EVENTS.SERVER.GROUP_KICK_TALLY, (tally) => {
      dispatch({ type: 'UPSERT_KICK_TALLY', payload: tally });
    });

    socket.on(EVENTS.SERVER.GROUP_MESSAGE, (msg) => {
      const myUsername = stateRef.current.user?.username;
      if (myUsername === undefined) return;

      const isOwn = msg.from === stateRef.current.user?.userId;
      // Item 12.4: inbound group message from a blocked sender drops before
      // decrypt — no bubble, no unread, no notification.
      if (!isOwn && isBlocked(msg.fromUsername, stateRef.current.blocked)) return;

      const myEntry = msg.ciphertexts.find((c) => c.to === myUsername);
      if (myEntry === undefined) {
        const built = buildDecryptedGroupMessage(msg, '[Encrypted]', true, isOwn);
        dispatch({ type: 'ADD_GROUP_MESSAGE', payload: built });
        noteIncomingGroup(msg.groupId, built, isOwn);
        return;
      }

      e2eeRef.current.decrypt(msg.fromUsername, myEntry.ciphertext, myEntry.iv).then(
        (plaintext) => {
          if (ingestAvatarEnvelope(plaintext, msg.fromUsername)) return;
          const built = buildDecryptedGroupMessage(msg, plaintext, false, isOwn);
          if (!shouldStoreAtIngestion(built.expiresAt, Date.now())) return;
          dispatch({ type: 'ADD_GROUP_MESSAGE', payload: built });
          noteIncomingGroup(msg.groupId, built, isOwn);
        },
        () => {
          const built = buildDecryptedGroupMessage(msg, '[Decryption failed]', true, isOwn);
          if (!shouldStoreAtIngestion(built.expiresAt, Date.now())) return;
          dispatch({ type: 'ADD_GROUP_MESSAGE', payload: built });
          noteIncomingGroup(msg.groupId, built, isOwn);
        },
      );
    });

    socket.on(EVENTS.SERVER.GROUP_HISTORY_RESULT, (result) => {
      if (result.groupId === undefined) return;
      for (const msg of result.messages ?? []) {
        const myUsername = stateRef.current.user?.username;
        if (myUsername === undefined) return;
        const isOwn = msg.from === stateRef.current.user?.userId;
        const myEntry = msg.ciphertexts.find(
          (c: { to: string; ciphertext: string; iv: string }) => c.to === myUsername,
        );
        if (myEntry === undefined) {
          const built = buildDecryptedGroupMessage(msg, '[Encrypted]', true, isOwn);
          dispatch({ type: 'ADD_GROUP_MESSAGE', payload: built });
          return;
        }
        void e2eeRef.current.decrypt(msg.fromUsername, myEntry.ciphertext, myEntry.iv).then(
          (plaintext) => {
            if (ingestAvatarEnvelope(plaintext, msg.fromUsername)) return;
            const built = buildDecryptedGroupMessage(msg, plaintext, false, isOwn);
            if (!shouldStoreAtIngestion(built.expiresAt, Date.now())) return;
            dispatch({ type: 'ADD_GROUP_MESSAGE', payload: built });
          },
          () => {
            const built = buildDecryptedGroupMessage(msg, '[Decryption failed]', true, isOwn);
            if (!shouldStoreAtIngestion(built.expiresAt, Date.now())) return;
            dispatch({ type: 'ADD_GROUP_MESSAGE', payload: built });
          },
        );
      }
    });

    socket.on(EVENTS.SERVER.STARRED_RESULT, (result) => {
      setStarredIds(new Set(result.ids ?? []));
    });

    socket.on(EVENTS.SERVER.NOTIF_PREFS_RESULT, (result) => {
      if (result.conversationKey === 'global') {
        setNotifMutedState(result.muted);
      }
    });

    // ── Item 14: devices, pairing, linked login ──
    socket.on(EVENTS.SERVER.DEVICE_LIST_RESULT, (payload) => {
      devicesController.handleList(payload);
    });
    socket.on(EVENTS.SERVER.DEVICE_PAIR_CREATED, (payload) => {
      devicesController.handleCreated(payload);
    });
    socket.on(EVENTS.SERVER.DEVICE_PAIR_REQUEST, (payload) => {
      devicesController.handleRequest(payload);
    });
    socket.on(EVENTS.SERVER.DEVICE_PAIR_APPROVED, (payload) => {
      devicesController.handleApproved(payload);
    });
    socket.on(EVENTS.SERVER.DEVICE_PAIR_DENIED, (payload) => {
      devicesController.handleDenied(payload);
    });
    socket.on(EVENTS.SERVER.DEVICE_PAIR_ACCEPTED, (payload) => {
      devicesController.handleAccepted(payload);
    });
    socket.on(EVENTS.SERVER.DEVICE_PAIR_STATUS_RESULT, (payload) => {
      void devicesController.handleStatus(payload);
    });
    socket.on(EVENTS.SERVER.DEVICE_LOGIN_SUCCESS, (payload) => {
      pendingGuestRef.current = null;
      devicesController.handleLoginSuccess(payload);
      dispatch({
        type: 'SET_USER',
        payload: { userId: payload.userId, username: payload.username, isGuest: false },
      });
    });
    socket.on(EVENTS.SERVER.DEVICE_LOGIN_ERROR, (payload) => {
      devicesController.handleLoginError(payload);
    });
    socket.on(EVENTS.SERVER.DEVICE_REVOKED, (payload) => {
      const wasOurs =
        payload.deviceId === getDeviceId() || payload.deviceId === loadLinkedDevice()?.deviceId;
      devicesController.handleRevoked(payload);
      if (wasOurs) {
        showError('This device was revoked.');
        logoutRef.current();
      }
    });

    socket.on(EVENTS.SERVER.GROUP_MESSAGE_DELIVERY_FAILED, (data) => {
      showError(data.message);
    });

    socket.on(EVENTS.SERVER.DELIVERY_FAILED, (result) => {
      if (!result.delivered) {
        showError(`Message to ${result.to} failed: ${friendlyReason(result.reason)}`);
      }
    });

    socket.on(EVENTS.SERVER.MESSAGE_REJECTED, (data) => {
      showError(data.reason);
      runLatestPendingOp();
    });

    socket.on(EVENTS.SERVER.ERROR, (data) => {
      showError(data.message);
      // A rejected join only surfaces as this generic error — abort the
      // pending join rather than sticking on "Joining call…".
      groupCallRef.current?.serverError();
      // Pairing flows also fail through this channel (invalid code, device
      // cap, rate limit): surface it in the devices panel instead of
      // polling until the pairing TTL expires.
      devicesController.handleError(data.message);
    });

    // ── Tier-1 events ──

    socket.on(EVENTS.SERVER.TYPING_CHANGED, (payload) => {
      const key =
        payload.groupId !== undefined
          ? `group:${payload.groupId}:${payload.fromUsername}`
          : `dm:${payload.fromUsername}`;

      const existingTimer = typingTimersRef.current.get(key);
      if (existingTimer !== undefined) {
        clearTimeout(existingTimer);
        typingTimersRef.current.delete(key);
      }

      if (!payload.active) {
        dispatch({ type: 'CLEAR_TYPING_KEY', payload: key });
        return;
      }

      dispatch({ type: 'SET_TYPING', payload: { key, expiresAt: Date.now() + TYPING_HIDE_MS } });
      const timer = setTimeout(() => {
        typingTimersRef.current.delete(key);
        dispatch({ type: 'CLEAR_TYPING_KEY', payload: key });
      }, TYPING_HIDE_MS);
      typingTimersRef.current.set(key, timer);
    });

    socket.on(EVENTS.SERVER.RECEIPT_READ, (payload) => {
      dispatch({
        type: 'SET_READ',
        payload: { peer: payload.fromUsername, upTo: payload.upTo },
      });
    });

    socket.on(EVENTS.SERVER.MESSAGE_REACTED, (payload) => {
      dispatch({
        type: 'SET_REACTION',
        payload: {
          targetId: payload.targetId,
          emoji: payload.emoji,
          username: payload.fromUsername,
          active: payload.active,
        },
      });
    });

    socket.on(EVENTS.SERVER.MESSAGE_EDITED, (payload) => {
      const list =
        payload.groupId !== undefined ? stateRef.current.groupMessages : stateRef.current.messages;
      const original = list.find((m) => m.id === payload.targetId);
      if (original === undefined) return;
      // The relay is stateless: only the original author may edit, and only
      // when the original was a text message (spec B author enforcement).
      if (original.fromUsername !== payload.fromUsername) return;
      if (original.media != null || original.poll != null || original.deleted) return;

      e2eeRef.current.decrypt(payload.fromUsername, payload.ciphertext, payload.iv).then(
        (plaintext) => {
          const parsed = parseEnvelope(plaintext);
          if (parsed.kind === 'media' || parsed.kind === 'poll' || parsed.kind === 'avatar') return;
          const body = parsed.kind === 'text' ? parsed.body : parsed.text;
          const reply = parsed.kind === 'text' ? parsed.reply : null;
          dispatch({
            type: 'EDIT_MESSAGE',
            payload: { targetId: payload.targetId, body, reply, edited: true },
          });
        },
        () => {},
      );
    });

    socket.on(EVENTS.SERVER.MESSAGE_DELETED, (payload) => {
      const list =
        payload.groupId !== undefined ? stateRef.current.groupMessages : stateRef.current.messages;
      const original = list.find((m) => m.id === payload.targetId);
      if (original === undefined) return;
      // Item 15.1: no actor-vs-author check — the relay authorizes every
      // redact (author/moderator in groups, either participant in a DM), so
      // a peer- or moderator-actor broadcast is legitimate by construction.
      // The old author-match guard swallowed those (and never updated the
      // originator, who is excluded from the fan-out). Idempotence only:
      if (original.deleted) return;
      dispatch({
        type: 'DELETE_MESSAGE',
        payload: { targetId: payload.targetId, deleted: true },
      });
    });

    // ── Poll events (B3): the server relays blindly, so every validity
    // rule below is enforced here against the decrypted poll definition.

    const findPollMessage = (pollId: string) => {
      const snapshot = stateRef.current;
      return (
        snapshot.messages.find((m) => m.id === pollId) ??
        snapshot.groupMessages.find((m) => m.id === pollId)
      );
    };

    socket.on(EVENTS.SERVER.POLL_VOTED, (payload) => {
      const message = findPollMessage(payload.pollId);
      // Unknown polls and tombstoned messages drop silently (C3).
      if (message === undefined || message.poll === null || message.deleted) return;
      if (stateRef.current.polls[payload.pollId]?.closed === true) return;
      // Our own vote was applied optimistically before the relay excluded us.
      if (payload.u === stateRef.current.user?.username) return;
      // Item 12.3: the relayed ballot must match the envelope's mode and
      // caps — anything else drops (no oracle, no crash).
      const mode = message.poll.mode ?? 'single';
      const ballot = wireToBallot(mode, payload);
      if (ballot === null || !validateBallot(mode, message.poll.options.length, ballot)) return;
      dispatch({
        type: 'SET_POLL_VOTE',
        payload: { pollId: payload.pollId, username: payload.u, ballot },
      });
    });

    socket.on(EVENTS.SERVER.POLL_CLOSED, (payload) => {
      const message = findPollMessage(payload.pollId);
      if (message === undefined || message.poll === null || message.deleted) return;
      // Only the poll author's close is applied; anything else is ignored.
      if (payload.u !== message.fromUsername) return;
      if (stateRef.current.polls[payload.pollId]?.closed === true) return;
      dispatch({ type: 'SET_POLL_CLOSED', payload: { pollId: payload.pollId, closed: true } });
    });

    socket.on(EVENTS.SERVER.PROFILE_UPDATED, (payload) => {
      dispatch({
        type: 'SET_PROFILE',
        payload: {
          username: payload.username,
          displayName: payload.displayName,
          status: payload.status,
        },
      });
    });

    // ── Tier-3 events (A/B/C) ──

    socket.on(EVENTS.SERVER.MESSAGE_PINNED, (payload) => {
      const key = relayKeyFor(payload, stateRef.current.user?.username);
      if (key === null) return;
      dispatch({
        type: 'APPLY_PIN_RELAY',
        payload: { key, targetId: payload.targetId, pinned: payload.pinned },
      });
    });

    socket.on(EVENTS.SERVER.DISAPPEARING_CHANGED, (payload) => {
      const key = relayKeyFor(payload, stateRef.current.user?.username);
      if (key === null) return;
      dispatch({ type: 'SET_DISAPPEARING', payload: { key, seconds: payload.seconds } });
    });

    socket.on(EVENTS.SERVER.GROUP_UPDATED, (payload) => {
      dispatch({
        type: 'UPDATE_GROUP',
        payload: {
          groupId: payload.groupId,
          name: payload.name,
          description: payload.description,
          ...(payload.topology !== undefined ? { topology: payload.topology } : {}),
        },
      });
    });

    // ── Item 12.1: invite list, join outcomes, approval queue ──
    socket.on(EVENTS.SERVER.GROUP_INVITE_LIST_RESULT, (payload) => {
      dispatch({
        type: 'SET_GROUP_INVITES',
        payload: { groupId: payload.groupId, invites: payload.invites },
      });
    });

    socket.on(EVENTS.SERVER.GROUP_JOIN_RESULT, (payload) => {
      // 'member': the GROUP_CREATED snapshot already carries membership.
      if (payload.status === 'pending') {
        showError('Join request sent — waiting for moderator approval');
      }
    });

    socket.on(EVENTS.SERVER.GROUP_JOIN_ERROR, (payload) => {
      const reasons: Record<GroupJoinErrorPayload['reason'], string> = {
        invalid_key: 'That invite link is not valid',
        expired: 'This invite has expired',
        revoked: 'This invite was revoked',
        exhausted: 'This invite has already been used up',
        full: 'This group is full',
        rate_limited: 'Too many attempts — wait a minute and try again',
      };
      showError(reasons[payload.reason] ?? 'Could not join the group');
    });

    socket.on(EVENTS.SERVER.GROUP_JOIN_REQUESTED, (payload) => {
      const existing = stateRef.current.joinRequests[payload.groupId] ?? [];
      if (!existing.some((request) => request.username === payload.username)) {
        dispatch({
          type: 'SET_JOIN_REQUESTS',
          payload: {
            groupId: payload.groupId,
            requests: [
              ...existing,
              {
                userId: payload.userId,
                username: payload.username,
                inviteId: payload.inviteId,
                requestedAt: Date.now(),
              },
            ],
          },
        });
      }
      showError(`${payload.username} wants to join the group`);
    });

    socket.on(EVENTS.SERVER.GROUP_JOIN_REQUESTS_RESULT, (payload) => {
      dispatch({
        type: 'SET_JOIN_REQUESTS',
        payload: { groupId: payload.groupId, requests: payload.requests },
      });
    });

    socket.on(EVENTS.SERVER.GROUP_JOIN_DECIDED, (payload) => {
      showError(
        payload.approved ? 'Your join request was approved' : 'Your join request was declined',
      );
    });

    // Generic ack only — no per-target oracle (item 12.4).
    socket.on(EVENTS.SERVER.REPORT_ACKED, () => {
      showError('Report received');
    });

    socket.on(EVENTS.SERVER.NOTICE, (payload) => {
      showError(payload.message);
    });

    // ── Tier-8 call signaling ──
    socket.on(EVENTS.SERVER.CALL_OFFER, (payload) => {
      pendingOfferSdpRef.current = payload.sdp;
      dispatch({
        type: 'SET_CALL_STATE',
        payload: { state: 'incoming', peer: payload.fromUsername },
      });
    });
    socket.on(EVENTS.SERVER.CALL_ANSWER, async (payload) => {
      const pc = callPcRef.current;
      if (pc !== null && payload.sdp) {
        try {
          await pc.setRemoteDescription(
            new RTCSessionDescription({ type: 'answer', sdp: payload.sdp }),
          );
          for (const c of pendingIceRef.current) await pc.addIceCandidate(c);
          pendingIceRef.current = [];
        } catch {}
      }
      dispatch({
        type: 'SET_CALL_STATE',
        payload: { state: 'connected', peer: stateRef.current.callPeer },
      });
      // Item 13: redial list — pushed on call connect, RAM only.
      if (stateRef.current.callPeer !== null) {
        dispatch({
          type: 'PUSH_RECENT_CALL',
          payload: { peer: stateRef.current.callPeer, at: Date.now() },
        });
      }
    });

    socket.on(EVENTS.SERVER.CALL_ICE, async (payload) => {
      const pc = callPcRef.current;
      try {
        const cand = JSON.parse(payload.candidate) as RTCIceCandidateInit;
        if (pc !== null && pc.remoteDescription !== null) {
          await pc.addIceCandidate(new RTCIceCandidate(cand));
        } else {
          pendingIceRef.current.push(new RTCIceCandidate(cand));
        }
      } catch {}
    });
    socket.on(EVENTS.SERVER.CALL_END, () => {
      if (callPcRef.current !== null) {
        callPcRef.current.close();
        callPcRef.current = null;
      }
      if (callLocalStreamRef.current !== null) {
        for (const t of callLocalStreamRef.current.getTracks()) t.stop();
        callLocalStreamRef.current = null;
      }
      teardownCallAudio();
      pendingOfferSdpRef.current = null;
      pendingIceRef.current = [];
      dispatch({ type: 'SET_CALL_STATE', payload: { state: 'idle', peer: null } });
    });
    socket.on(EVENTS.SERVER.CALL_REJECT, () => {
      if (callPcRef.current !== null) {
        callPcRef.current.close();
        callPcRef.current = null;
      }
      if (callLocalStreamRef.current !== null) {
        for (const t of callLocalStreamRef.current.getTracks()) t.stop();
        callLocalStreamRef.current = null;
      }
      teardownCallAudio();
      pendingOfferSdpRef.current = null;
      pendingIceRef.current = [];
      dispatch({ type: 'SET_CALL_STATE', payload: { state: 'idle', peer: null } });
    });

    // ── Group call signaling (mesh + SFU credentials) ──
    socket.on(EVENTS.SERVER.GROUP_CALL_ROSTER, (payload) => {
      ensureGroupCall().roster(payload);
    });
    socket.on(EVENTS.SERVER.GROUP_CALL_JOINED, (payload) => {
      void ensureGroupCall().joined(payload);
    });
    socket.on(EVENTS.SERVER.GROUP_CALL_LEFT, (payload) => {
      ensureGroupCall().left(payload);
    });
    socket.on(EVENTS.SERVER.GROUP_CALL_OFFER, (payload) => {
      void ensureGroupCall().offer(payload);
    });
    socket.on(EVENTS.SERVER.GROUP_CALL_ANSWER, (payload) => {
      void ensureGroupCall().answer(payload);
    });
    socket.on(EVENTS.SERVER.GROUP_CALL_ICE, (payload) => {
      void ensureGroupCall().ice(payload);
    });
    socket.on(EVENTS.SERVER.GROUP_CALL_SFU_CREDENTIALS, (payload) => {
      void ensureGroupCall().sfuCredentials(payload);
    });

    // ── Item 13: in-call chat / raise-hand / SFU key relays ──
    socket.on(EVENTS.SERVER.CALL_CHAT, (payload) => {
      void (async () => {
        const self = stateRef.current.user?.username;
        if (self === undefined || stateRef.current.callState === 'idle') return;
        // The server relays to any online user; only the live call peer's
        // messages (and never our own echo — see sendCallChat) render.
        if (payload.fromUsername === self) return;
        if (payload.fromUsername !== stateRef.current.callPeer) return;
        const text = await decryptCallChatEntry(
          e2eeRef.current,
          payload.fromUsername,
          [{ to: self, ciphertext: payload.ciphertext, iv: payload.iv }],
          self,
        );
        if (text === null) return;
        dispatch({
          type: 'SET_CALL_CHAT',
          payload: {
            id: crypto.randomUUID(),
            fromUsername: payload.fromUsername,
            text,
            at: payload.at,
            self: false,
          },
        });
      })();
    });
    socket.on(EVENTS.SERVER.CALL_HAND, (payload) => {
      const self = stateRef.current.user?.username;
      if (self === undefined || stateRef.current.callState === 'idle') return;
      if (payload.fromUsername === self) {
        dispatch({ type: 'SET_CALL_HAND', payload: { who: 'self', raised: payload.raised } });
        return;
      }
      if (payload.fromUsername !== stateRef.current.callPeer) return;
      dispatch({ type: 'SET_CALL_HAND', payload: { who: 'peer', raised: payload.raised } });
    });
    socket.on(EVENTS.SERVER.GROUP_CALL_CHAT, (payload) => {
      void (async () => {
        const self = stateRef.current.user?.username;
        if (self === undefined) return;
        const snapshot = groupCallSnapshotRef.current;
        // Rendered only while this call is live (spec 13.1); anything
        // relayed outside the call is dropped on the floor.
        if (snapshot.state === 'idle' || snapshot.groupId !== payload.groupId) return;
        if (payload.fromUsername === self) return; // own echo, appended at send
        const text = await decryptCallChatEntry(
          e2eeRef.current,
          payload.fromUsername,
          payload.ciphertexts,
          self,
        );
        if (text === null) return;
        dispatch({
          type: 'SET_GROUP_CALL_CHAT',
          payload: {
            id: crypto.randomUUID(),
            fromUsername: payload.fromUsername,
            text,
            at: payload.at,
            self: false,
          },
        });
      })();
    });
    socket.on(EVENTS.SERVER.GROUP_CALL_HAND, (payload) => {
      ensureGroupCall().hand(payload);
    });
    socket.on(EVENTS.SERVER.GROUP_CALL_HAND_STATE, (payload) => {
      ensureGroupCall().handState(payload);
    });
    socket.on(EVENTS.SERVER.GROUP_CALL_KEY, (payload) => {
      void ensureGroupCall().sfuKey(payload);
    });

    socket.connect();

    return () => {
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
      socket.io.off('reconnect_attempt', handleReconnectAttempt);
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      socket.removeAllListeners();
      socket.disconnect();
      groupCallRef.current?.dispose();
      groupCallRef.current = null;
      mediaTokenRef.current = null;
      clearMediaCache();
      clearTypingTimers();
      if (errorTimerRef.current !== null) {
        clearTimeout(errorTimerRef.current);
        errorTimerRef.current = null;
      }
    };
  }, [
    clearTypingTimers,
    computeUpTo,
    devicesController,
    ensureGroupCall,
    runLatestPendingOp,
    sendReadReceipt,
    showError,
    stopTyping,
    teardownCallAudio,
    teardownGroupCall,
  ]);

  // One expiry sweeper per client (spec C): 10 s cadence over the public
  // purgeExpired seam; the cleanup is the interval's disposer.
  useEffect(() => startPurgeInterval((nowMs) => purgeExpiredNow(nowMs)), [purgeExpiredNow]);

  const value: ChatContextValue = {
    user: state.user,
    login,
    register,
    joinAsGuest,
    logout,
    devicesController,
    users: state.users,
    messages: state.messages,
    sendMessage,
    sendMediaMessage,
    sendMediaFiles,
    sendPollMessage,
    groups: state.groups,
    groupMessages: state.groupMessages,
    directory: state.directory,
    kickTallies: state.kickTallies,
    createGroup,
    sendGroupMessage,
    sendGroupMediaMessage,
    sendGroupPollMessage,
    mediaToken: mediaTokenRef.current,
    showError,
    setAvatar,
    removeAvatar,
    addMember,
    removeMember,
    voteKick,
    promoteMember,
    demoteMember,
    redactMessage,
    startBurnCountdown,
    startCall,
    acceptCall,
    rejectCall,
    endCall,
    audioSettings,
    updateAudioSettings,
    theme,
    setTheme,
    callMuted,
    toggleCallMute,
    callRemoteStream,
    groupCallState: groupCall.state,
    groupCallPeers: groupCall.peers,
    groupCallLocalStream: groupCall.localStream,
    groupCallGroupId: groupCall.groupId,
    groupCallTopology: groupCall.topology,
    joinGroupCall,
    leaveGroupCall,
    setGroupTopology,
    setGroupPersistent,
    loadGroupHistory,
    starredIds,
    starMessage,
    loadStarred,
    notifMuted,
    setNotifMuted,
    privacyOnly,
    setPrivacyOnly,
    connectionStatus: state.connectionStatus,
    error: state.error,
    unread: state.unread,
    reactions: state.reactions,
    readUpTo: state.readUpTo,
    typing: state.typing,
    profiles: state.profiles,
    displayNameOf: (username: string) => state.profiles[username]?.displayName || username,
    setOpenConversation,
    sendTyping,
    stopTyping,
    toggleReaction,
    editMessage,
    deleteMessage,
    polls: state.polls,
    votePoll,
    closePoll,
    createInvite,
    listInvites,
    revokeInvite,
    joinGroupViaLink,
    loadJoinRequests,
    decideJoinRequest,
    groupInvites: state.groupInvites,
    joinRequests: state.joinRequests,
    setMemberRole,
    setAnnounceOnly,
    sendReport,
    blocked: state.blocked,
    blockUser,
    unblockUser,
    updateProfile,
    pins: state.pins,
    dmDisappearing: state.dmDisappearing,
    callState: state.callState,
    callPeer: state.callPeer,
    // ── Item 13 ──
    callChat: state.callChat,
    groupCallChat: state.groupCallChat,
    recentCalls: state.recentCalls,
    callHand: state.callHand,
    callCameraOff,
    callSharing,
    callPeerSharing,
    callLocalStream,
    sendCallChat,
    sendGroupCallChat,
    toggleCallHand,
    toggleCallCamera,
    startCallShare,
    stopCallShare,
    setCallInputDevice,
    groupCallHands: groupCall.hands,
    groupCallMuted: groupCall.muted,
    groupCallCameraOff: groupCall.cameraOff,
    groupCallSharing: groupCall.localSharing,
    groupCallSpeakingUserId: groupCall.speakingUserId,
    groupCallLocalScreenStream: groupCall.localScreenStream,
    toggleGroupMute,
    toggleGroupCamera,
    toggleGroupShare,
    toggleGroupHand,
    setGroupInputDevice,
    sendPin,
    getSafetyNumber,
    setDisappearing,
    updateGroup,
    setGroupSelfDestruct,
    purgeExpired: purgeExpiredNow,
  };

  return <ChatContext value={value}>{children}</ChatContext>;
}
