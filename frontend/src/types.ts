// ── Domain types ──

export type UserInfo = {
  readonly userId: string;
  readonly username: string;
  readonly socketId: string;
  readonly joinedAt: number;
  // Last time the server saw activity from this user's socket; stamped on by
  // the server, falls back to joinedAt.
  readonly lastActiveAt?: number;
  // Profile fields are stamped on by the server from its in-memory store.
  readonly displayName?: string;
  readonly status?: string;
};

// ── Payload types ──

export type EncryptedMessagePayload = {
  readonly id: string;
  readonly to: string;
  readonly ciphertext: string;
  readonly iv: string;
};

export type E2eePublicKeyPayload = {
  readonly to: string;
  readonly publicKey: string;
  readonly mlkemPublicKey?: string;
};

export type PrivateMessage = {
  readonly from: string;
  readonly fromUsername: string;
  readonly to: string;
  readonly toUsername: string;
  readonly id: string;
  readonly ciphertext: string;
  readonly iv: string;
  readonly timestamp: number;
};

// Reply reference carried inside a v2 text envelope (C4).
export type ReplyRef = {
  readonly id: string;
  readonly u: string;
  readonly e: string;
};

// Envelope v2: plaintext of newly sent text messages is discriminated JSON.
// `exp` is the optional Tier-3 expiry stamp (epoch ms) inside the ciphertext.
export type TextEnvelope = {
  readonly t: 'text';
  readonly b: string;
  readonly r?: ReplyRef;
  readonly exp?: number;
};

// Poll definition carried inside the E2EE plaintext (B1) — the server only
// ever relays the ciphertext, never the question or options.
export type PollEnvelope = {
  readonly t: 'poll';
  readonly q: string;
  readonly o: readonly string[];
  readonly exp?: number;
  // Item 12.3: absent/unknown mode is read as 'single'; `c` holds the quiz
  // correct-answer indices and is kept only when m === 'quiz'.
  readonly m?: PollMode;
  readonly c?: readonly number[];
};

// Decrypted poll definition attached to a message for the UI.
// Item 12.3: `mode` defaults to 'single' when absent or unknown on the
// wire; `correct` survives only for quiz polls.
export type PollMode = 'single' | 'multi' | 'quiz' | 'ranked';

export type PollDefinition = {
  readonly question: string;
  readonly options: readonly string[];
  readonly mode?: PollMode;
  readonly correct?: readonly number[];
};

// Result of the ordered envelope parse (C3): media → text → poll → legacy raw.
// `expiresAt` carries a valid `exp` (epoch ms) or null when absent/malformed —
// a malformed field is dropped, never rejected (drop-never-reject, as with `d`).
export type AvatarEntry = {
  readonly f: string;
  readonly k: string;
  readonly i: string;
  readonly s: string;
  readonly ts: number;
};

export type ParsedEnvelope =
  | {
      readonly kind: 'media';
      readonly descriptor: MediaDescriptor;
      // Item 11.1: optional caption and album extras. Old clients drop both
      // keys and render only the primary descriptor.
      readonly cap?: string;
      readonly al?: readonly MediaDescriptor[];
      readonly expiresAt: number | null;
    }
  | {
      readonly kind: 'avatar';
      readonly entry: AvatarEntry;
      readonly expiresAt: number | null;
    }
  | {
      readonly kind: 'text';
      readonly body: string;
      readonly reply: ReplyRef | null;
      readonly expiresAt: number | null;
      // Item 15.1: burn-on-read delay (seconds) when the envelope carried a
      // valid `burn`; absent otherwise. Rides inside the ciphertext.
      readonly burnSeconds?: number;
    }
  | { readonly kind: 'poll'; readonly poll: PollDefinition; readonly expiresAt: number | null }
  | { readonly kind: 'system'; readonly text: string; readonly expiresAt: number | null }
  | { readonly kind: 'raw'; readonly text: string; readonly expiresAt: number | null };

// Decrypted view of a PrivateMessage (what the UI renders)
export type DecryptedMessage = {
  readonly id: string;
  readonly from: string;
  readonly fromUsername: string;
  readonly to: string;
  readonly toUsername: string;
  readonly plaintext: string;
  // Envelope-unwrapped body; '' for media and failed decryptions.
  readonly body: string;
  readonly reply: ReplyRef | null;
  readonly edited: boolean;
  readonly deleted: boolean;
  readonly timestamp: number;
  readonly isOwn: boolean;
  readonly decryptionFailed: boolean;
  readonly media: MediaDescriptor | null;
  // Item 11.1: caption + album extras for media envelopes (absent otherwise).
  readonly mediaCap?: string;
  readonly mediaAlbum?: readonly MediaDescriptor[];
  readonly poll: PollDefinition | null;
  // Tier-3 C: present only when the envelope carried a valid `exp`.
  readonly expiresAt?: number;
  // Tier-4 E: system control message (rendered centered/muted).
  readonly isSystem?: boolean;
  // Item 15.1: burn-on-read delay (seconds); present only when the envelope
  // carried a valid `burn`. Incoming messages start a countdown on first
  // render; the flag itself never leaves the ciphertext.
  readonly burnSeconds?: number;
};

// ── Media types ──

export type MediaTokenPayload = {
  readonly token: string;
};

// Descriptor carried inside the E2EE plaintext of a media message (A.2).
export type MediaDescriptor = {
  readonly t: 'media';
  readonly v: 1;
  readonly fileId: string;
  readonly key: string;
  readonly iv: string;
  readonly sha256: string;
  readonly mime: string;
  readonly size: number;
  readonly w?: number;
  readonly h?: number;
  readonly name?: string;
  // Voice duration in seconds; present only when 0 < d <= 300 (B2).
  readonly d?: number;
  // Chunked upload (item 11.1): present only when n > 1. The ciphertext on
  // the server is n independently sealed parts; nonce = iv XOR the LE32
  // chunk index in the first four bytes. `cs` is the plaintext chunk size.
  readonly n?: number;
  readonly cs?: number;
};

// ── Group types ──

// Mesh keeps media peer-to-peer; SFU forwards it through the media server.
// The choice is per room and admin-controlled.
export type CallTopology = 'mesh' | 'sfu';

// Item 12.2: fixed roles. The creator is the immutable owner; admins grant
// and revoke moderators; moderators delete and invite but never promote.
export type GroupRole = 'owner' | 'admin' | 'moderator' | 'member';

export type GroupMember = {
  readonly userId: string;
  readonly username: string;
  readonly isAdmin: boolean;
  // Derived server-side; pre-item-12 servers omit it (normalized on load).
  readonly role?: GroupRole;
  // Profile fields are stamped on by the server from its in-memory store.
  readonly displayName?: string;
  readonly status?: string;
};

export type GroupInfo = {
  readonly groupId: string;
  readonly name: string;
  // Tier-3 A: defaults applied on ingress for pre-Tier-3 servers.
  readonly description: string;
  // Tier-3 C: conversation timer in seconds (0 = off).
  readonly disappearing: number;
  // Tier-7: whether messages survive server restart.
  readonly persistent: boolean;
  // Per-room call topology; old servers omit it and normalize to 'mesh'.
  readonly topology: CallTopology;
  // Item 12.3: announce channel — only owner/admin may post when set.
  readonly announceOnly: boolean;
  readonly members: readonly GroupMember[];
  readonly createdBy: string;
  readonly createdAt: number;
  // Item 15.2: self-destruct rules (absent on old servers / off = null).
  // `destroyAt` fixed epoch-ms deadline, `idleDays` inactivity window.
  readonly destroyAt?: number | null;
  readonly idleDays?: number | null;
  readonly lastActivityAt?: number;
};

// Wire shape tolerated from old servers: the two Tier-3 fields may be
// absent in JSON and are normalized to '' / 0 before they reach state.
export type GroupInfoJson = Omit<
  GroupInfo,
  'description' | 'disappearing' | 'persistent' | 'topology' | 'announceOnly'
> & {
  readonly description?: string;
  readonly disappearing?: number;
  readonly persistent?: boolean;
  readonly topology?: CallTopology;
  readonly announceOnly?: boolean;
};

export type GroupEncryptedPayload = {
  readonly id: string;
  readonly groupId: string;
  readonly ciphertexts: readonly {
    readonly to: string;
    readonly ciphertext: string;
    readonly iv: string;
  }[];
};

export type GroupMessage = {
  readonly groupId: string;
  readonly from: string;
  readonly fromUsername: string;
  readonly id: string;
  readonly ciphertexts: readonly {
    readonly to: string;
    readonly ciphertext: string;
    readonly iv: string;
  }[];
  readonly timestamp: number;
};

export type DecryptedGroupMessage = {
  readonly id: string;
  readonly groupId: string;
  readonly from: string;
  readonly fromUsername: string;
  readonly plaintext: string;
  readonly body: string;
  readonly reply: ReplyRef | null;
  readonly edited: boolean;
  readonly deleted: boolean;
  readonly timestamp: number;
  readonly isOwn: boolean;
  readonly decryptionFailed: boolean;
  readonly media: MediaDescriptor | null;
  // Item 11.1: caption + album extras for media envelopes (absent otherwise).
  readonly mediaCap?: string;
  readonly mediaAlbum?: readonly MediaDescriptor[];
  readonly poll: PollDefinition | null;
  // Tier-3 C: present only when the envelope carried a valid `exp`.
  readonly expiresAt?: number;
  // Tier-4 E: system control message (rendered centered/muted).
  readonly isSystem?: boolean;
};

export type GroupTargetPayload = {
  readonly groupId: string;
  readonly username: string;
};

export type NoticePayload = {
  readonly message: string;
};

export type GroupMemberRemovedPayload = {
  readonly groupId: string;
  readonly username: string;
  readonly reason: 'removed' | 'kicked';
};

export type KickTally = {
  readonly groupId: string;
  readonly username: string;
  readonly votes: readonly string[];
  readonly required: number;
  readonly status: 'active' | 'passed' | 'expired';
  readonly expiresAt: number;
};

// ── Tier-1 relay payloads ──
// Mirrors backend/src/types.ts one-for-one (spec B).

export type TypingSendPayload = {
  readonly to?: string;
  readonly groupId?: string;
  readonly active: boolean;
};

export type ReceiptReadPayload = {
  readonly to: string;
  readonly upTo: number;
};

export type MessageReactPayload = {
  readonly to?: string;
  readonly groupId?: string;
  readonly targetId: string;
  readonly emoji: string;
  readonly active: boolean;
};

export type MessageEditPayload = {
  readonly to?: string;
  readonly groupId?: string;
  readonly targetId: string;
  readonly ciphertext: string;
  readonly iv: string;
};

export type MessageDeletePayload = {
  readonly to?: string;
  readonly groupId?: string;
  readonly targetId: string;
  // Item 12.2: declared author of the target; required for group deletes by
  // non-moderators (the server cross-checks it against relayed authorship).
  readonly from?: string;
};

export type ProfileUpdatePayload = {
  readonly displayName: string;
  readonly status: string;
};

export type TypingChangedPayload = {
  readonly from: string;
  readonly fromUsername: string;
  readonly to?: string;
  readonly groupId?: string;
  readonly active: boolean;
};

export type ReceiptReadRelay = {
  readonly from: string;
  readonly fromUsername: string;
  readonly upTo: number;
};

export type MessageReactedPayload = {
  readonly from: string;
  readonly fromUsername: string;
  readonly to?: string;
  readonly groupId?: string;
  readonly targetId: string;
  readonly emoji: string;
  readonly active: boolean;
  readonly timestamp: number;
};

export type MessageEditedPayload = {
  readonly from: string;
  readonly fromUsername: string;
  readonly to?: string;
  readonly groupId?: string;
  readonly targetId: string;
  readonly ciphertext: string;
  readonly iv: string;
  readonly timestamp: number;
};

export type MessageDeletedPayload = {
  readonly from: string;
  readonly fromUsername: string;
  readonly to?: string;
  readonly groupId?: string;
  readonly targetId: string;
  readonly timestamp: number;
};

export type ProfileUpdatedPayload = {
  readonly username: string;
  readonly displayName: string;
  readonly status: string;
};

// ── Poll relay payloads ──
// Mirrors backend/src/types.ts one-for-one (spec B3).

// Item 12.3: exactly one ballot shape rides the relay — a single option, a
// multi-choice set, or a ranked order. The server validates shape only.
export type PollVotePayload = {
  readonly pollId: string;
  readonly option?: number;
  readonly options?: readonly number[];
  readonly order?: readonly number[];
  readonly to?: string;
  readonly groupId?: string;
};

export type PollClosePayload = {
  readonly pollId: string;
  readonly to?: string;
  readonly groupId?: string;
};

export type PollVotedPayload = {
  readonly pollId: string;
  readonly option?: number;
  readonly options?: readonly number[];
  readonly order?: readonly number[];
  readonly u: string;
  readonly to?: string;
  readonly groupId?: string;
};

export type PollClosedPayload = {
  readonly pollId: string;
  readonly u: string;
  readonly to?: string;
  readonly groupId?: string;
};

// ── Tier-3 payloads ──
// Mirrors backend/src/types.ts one-for-one (spec A/B/C).

export type GroupUpdatePayload = {
  readonly groupId: string;
  readonly name?: string;
  readonly description?: string;
};

export type GroupTopologyPayload = {
  readonly groupId: string;
  readonly topology: CallTopology;
};

// Full-state apply: metadata travels together so clients overwrite the
// known fields and ignore groups they do not know. Older servers omit
// `topology`, in which case the current value is kept.
export type GroupUpdatedPayload = {
  readonly groupId: string;
  readonly name: string;
  readonly description: string;
  readonly topology?: CallTopology;
  readonly persistent?: boolean;
  readonly u: string;
  readonly timestamp: number;
};

// Item 15.2: self-destruct. Additive optional fields (0/null clear a
// rule); at least one field is always present on the wire.
export type GroupSelfDestructSetPayload = {
  readonly groupId: string;
  readonly destroyAt?: number | null;
  readonly idleDays?: number | null;
};

// Full-state broadcast to every member (actor included) — clients replace
// both fields and skip optimistic updates.
export type GroupSelfDestructChangedPayload = {
  readonly groupId: string;
  readonly destroyAt: number | null;
  readonly idleDays: number | null;
  readonly u: string;
  readonly timestamp: number;
};

// S→C: the sweeper purged the room — drop it locally (messages, keys).
export type GroupDeletedPayload = {
  readonly groupId: string;
  readonly reason: 'selfdestruct';
  readonly timestamp: number;
};

// ── Item 12 payloads: invites, joins, roles, announce, reports ────────

// Invite metadata only — key material (plaintext or hash) never echoes back.
export type GroupInviteDto = {
  readonly inviteId: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly maxUses: number;
  readonly uses: number;
  readonly revoked: boolean;
  readonly approval: boolean;
};

export type GroupInviteCreatedPayload = {
  readonly inviteId: string;
  readonly groupId: string;
  readonly expiresAt: number;
  readonly maxUses: number;
  readonly approval: boolean;
};

export type GroupInviteListResultPayload = {
  readonly groupId: string;
  readonly invites: readonly GroupInviteDto[];
};

export type GroupJoinResultPayload = {
  readonly groupId: string;
  readonly status: 'member' | 'pending';
};

export type GroupJoinErrorPayload = {
  readonly reason: 'invalid_key' | 'expired' | 'revoked' | 'exhausted' | 'full' | 'rate_limited';
};

export type GroupJoinRequestedPayload = {
  readonly groupId: string;
  readonly userId: string;
  readonly username: string;
  readonly inviteId: string;
};

export type GroupJoinRequestDto = {
  readonly userId: string;
  readonly username: string;
  readonly inviteId: string;
  readonly requestedAt: number;
};

export type GroupJoinRequestsResultPayload = {
  readonly groupId: string;
  readonly requests: readonly GroupJoinRequestDto[];
};

export type GroupJoinDecidedPayload = {
  readonly groupId: string;
  readonly approved: boolean;
};

export type GroupRoleSetPayload = {
  readonly groupId: string;
  readonly username: string;
  readonly role: 'admin' | 'moderator' | 'member';
};

export type GroupAnnounceSetPayload = {
  readonly groupId: string;
  readonly enabled: boolean;
};

export type ReportSendPayload = {
  readonly kind: 'user' | 'message';
  readonly target: string;
  readonly targetId?: string;
  readonly reason?: 'spam' | 'abuse' | 'other';
};

export type ReportAckedPayload = {
  readonly ok: true;
};

export type GroupInviteCreatePayload = {
  readonly groupId: string;
  readonly keyHash: string;
  readonly expiresMs?: number;
  readonly maxUses?: number;
  readonly approval?: boolean;
};

export type GroupInviteListPayload = {
  readonly groupId: string;
};

export type GroupInviteRevokePayload = {
  readonly groupId: string;
  readonly inviteId: string;
};

export type GroupJoinPayload = {
  readonly room: string;
  readonly keyHash: string;
};

export type GroupJoinRequestsPayload = {
  readonly groupId: string;
};

export type GroupJoinDecidePayload = {
  readonly groupId: string;
  readonly username: string;
  readonly approve: boolean;
};

// ── Group call signaling payloads ──
// Group calls reuse the 1:1 SDP/ICE wire shapes but carry the room they
// belong to, so relays stay scoped to one group.

export type GroupCallJoinPayload = { readonly groupId: string };
export type GroupCallLeavePayload = { readonly groupId: string };
export type GroupCallSfuTokenPayload = { readonly groupId: string };

export type GroupCallOfferPayload = {
  readonly groupId: string;
  readonly to: string;
  readonly sdp: string;
};

export type GroupCallAnswerPayload = {
  readonly groupId: string;
  readonly to: string;
  readonly sdp: string;
};

export type GroupCallIcePayload = {
  readonly groupId: string;
  readonly to: string;
  readonly candidate: string;
};

export type GroupCallPeerPayload = {
  readonly userId: string;
  readonly username: string;
};

export type GroupCallRosterPayload = {
  readonly groupId: string;
  readonly peers: readonly GroupCallPeerPayload[];
  // Item 13: users with a raised hand (absent = hand down).
  readonly hands?: Readonly<Record<string, boolean>>;
};

export type GroupCallJoinedPayload = {
  readonly groupId: string;
  readonly from: string;
  readonly fromUsername: string;
};

export type GroupCallLeftPayload = {
  readonly groupId: string;
  readonly from: string;
  readonly fromUsername: string;
};

export type GroupCallOfferRelay = {
  readonly groupId: string;
  readonly from: string;
  readonly fromUsername: string;
  readonly sdp: string;
};

export type GroupCallAnswerRelay = {
  readonly groupId: string;
  readonly from: string;
  readonly fromUsername: string;
  readonly sdp: string;
};

export type GroupCallIceRelay = {
  readonly groupId: string;
  readonly from: string;
  readonly fromUsername: string;
  readonly candidate: string;
};

export type SfuCredentialsPayload = {
  readonly groupId: string;
  readonly url: string;
  readonly token: string;
};

// ── Item 13: in-call chat, raise-hand, SFU key relay ──
// Same pairwise ciphertext shape as messages; the server relays verbatim
// and never stores any of it.

export type CallChatCipherEntry = {
  readonly to: string;
  readonly ciphertext: string;
  readonly iv: string;
};

export type CallChatPayload = {
  readonly to: string;
  readonly ciphertext: string;
  readonly iv: string;
};

export type CallChatRelay = {
  readonly from: string;
  readonly fromUsername: string;
  readonly ciphertext: string;
  readonly iv: string;
  readonly at: number;
};

export type GroupCallChatPayload = {
  readonly groupId: string;
  readonly ciphertexts: readonly CallChatCipherEntry[];
};

export type GroupCallChatRelay = {
  readonly groupId: string;
  readonly from: string;
  readonly fromUsername: string;
  readonly ciphertexts: readonly CallChatCipherEntry[];
  readonly at: number;
};

export type CallHandPayload = {
  readonly to: string;
  readonly raised: boolean;
};

export type CallHandRelay = {
  readonly from: string;
  readonly fromUsername: string;
  readonly raised: boolean;
};

export type GroupCallHandPayload = {
  readonly groupId: string;
  readonly raised: boolean;
};

export type GroupCallHandRelay = {
  readonly groupId: string;
  readonly from: string;
  readonly fromUsername: string;
  readonly raised: boolean;
};

// Transient SFU media-key distribution — relay-only, never stored.
export type GroupCallKeyPayload = {
  readonly groupId: string;
  readonly ciphertexts: readonly CallChatCipherEntry[];
};

export type GroupCallKeyRelay = {
  readonly groupId: string;
  readonly from: string;
  readonly fromUsername: string;
  readonly ciphertexts: readonly CallChatCipherEntry[];
  readonly at: number;
};

// Snapshot handed to SFU joiners right after sfu_credentials.
export type GroupCallHandStatePayload = {
  readonly groupId: string;
  readonly hands: Readonly<Record<string, boolean>>;
};

export type MessagePinPayload = {
  readonly to?: string;
  readonly groupId?: string;
  readonly targetId: string;
  readonly pinned: boolean;
};

export type MessagePinnedPayload = {
  readonly targetId: string;
  readonly pinned: boolean;
  readonly u: string;
  readonly to?: string;
  readonly groupId?: string;
};

export type DisappearingSetPayload = {
  readonly to?: string;
  readonly groupId?: string;
  readonly seconds: number;
};

// `u` rides relays (the acting username); the join-time heal emit carries
// only the timer and the peer, so clients must treat `u` as optional.
export type DisappearingChangedPayload = {
  readonly seconds: number;
  readonly u?: string;
  readonly to?: string;
  readonly groupId?: string;
};

// ── Client-side poll state ──

// pollId → voter username → chosen option index (last write wins), plus the
// closed flag applied optimistically or from `poll:closed` (C3/C4).
// Item 12.3: one cast ballot per voter — single/quiz store the chosen
// option index, multi the chosen index set, ranked the full order.
export type PollBallot = number | readonly number[];

export type PollState = {
  readonly tallies: Readonly<Record<string, PollBallot>>;
  readonly closed: boolean;
};

// ── Client-side tier-1 state shapes ──

// A conversation as addressed by client features (typing, reactions, unread).
export type ConversationTarget =
  | { readonly kind: 'dm'; readonly username: string }
  | { readonly kind: 'group'; readonly groupId: string };

// targetId → emoji → usernames of reactors.
export type ReactionAgg = Readonly<Record<string, readonly string[]>>;

export type UnreadEntry = {
  readonly count: number;
  readonly mention: boolean;
};

export type ProfileEntry = {
  readonly displayName: string;
  readonly status: string;
};

// Fixed quick-picker set — order is part of the contract (C5).
export const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🎉', '🔥', '👀'] as const;

// ── Auth payloads ──

export type RegisterPayload = {
  readonly username: string;
  readonly password: string;
  readonly pin?: string;
  // Item 14: stable per-browser device identity (localStorage).
  readonly deviceId?: string;
  readonly name?: string;
};

export type LoginPayload = {
  readonly username: string;
  readonly password: string;
  readonly pin?: string;
  readonly deviceId?: string;
  readonly name?: string;
};

// ── Item 14: devices, pairing, push ──

export type DeviceDto = {
  readonly deviceId: string;
  readonly name: string;
  readonly kind: 'self' | 'linked';
  readonly createdAt: number;
  readonly lastSeenAt: number;
  readonly expiresAt: number | null;
  readonly revoked: boolean;
  readonly pushEnabled: boolean;
  readonly tokenSet: boolean;
  readonly connected: boolean;
};

export type DeviceListResultPayload = {
  readonly devices: readonly DeviceDto[];
};

export type DeviceRevokePayload = {
  readonly deviceId: string;
};

export type DeviceRevokedPayload = {
  readonly deviceId: string;
};

export type DevicePairCreatePayload = {
  readonly name: string;
  readonly signPub: string;
};

export type DevicePairCreatedPayload = {
  readonly pairingId: string;
  readonly code: string;
  readonly expiresAt: number;
};

export type DevicePairAcceptPayload = {
  readonly code: string;
  readonly name: string;
  readonly encPub: string;
  readonly sigPub: string;
};

export type DevicePairAcceptedPayload = {
  readonly pairingId: string;
};

export type DevicePairRequestPayload = {
  readonly pairingId: string;
  readonly name: string;
  readonly encPub: string;
  readonly sigPub: string;
};

export type DevicePairApprovePayload = {
  readonly pairingId: string;
  readonly cert: string;
  readonly sig: string;
  readonly ciphertext: string;
  readonly iv: string;
};

export type DevicePairApprovedPayload = {
  readonly pairingId: string;
};

export type DevicePairDenyPayload = {
  readonly pairingId: string;
};

export type DevicePairDeniedPayload = {
  readonly pairingId: string;
};

export type DevicePairStatusPayload = {
  readonly pairingId: string;
};

export type DevicePairStatusResultPayload = {
  readonly state: 'pending' | 'approved' | 'denied' | 'expired';
  readonly username?: string;
  readonly deviceId?: string;
  readonly cert?: string;
  readonly keyBlob?: { readonly ciphertext: string; readonly iv: string };
};

export type DeviceLoginPayload = {
  readonly deviceId: string;
  readonly ts: number;
  readonly sig: string;
};

export type DeviceLoginSuccessPayload = {
  readonly userId: string;
  readonly username: string;
  readonly deviceId: string;
};

export type DeviceLoginErrorPayload = {
  readonly reason:
    | 'unknown_device'
    | 'revoked'
    | 'expired'
    | 'bad_signature'
    | 'stale_timestamp'
    | 'validation_failed'
    | 'rate_limited';
};

export type PushRegisterPayload = {
  readonly token: string;
  readonly platform: 'fcm' | 'apns';
};

export type PushSetPayload = {
  readonly enabled: boolean;
};

// `auth:logout` — empty strict body: revoke this socket's media token.
export type AuthLogoutPayload = Record<string, never>;

export type PushResultPayload = {
  readonly ok: boolean;
  readonly error?: string;
};

// ── Result types (discriminated unions) ──

export type RegisterResult =
  | { readonly kind: 'register_success'; readonly userId: string; readonly username: string }
  | { readonly kind: 'register_error'; readonly reason: string };

export type LoginResult =
  | { readonly kind: 'login_success'; readonly userId: string; readonly username: string }
  | { readonly kind: 'login_error'; readonly reason: string };

export type DeliveryResult =
  | { readonly delivered: true }
  | {
      readonly delivered: false;
      readonly reason: 'user_disconnected' | 'user_not_found';
      readonly to: string;
    };

// ── E2EE relay ──

export type E2eePublicKeyRelay = {
  readonly from: string;
  readonly fromUsername: string;
  readonly publicKey: string;
  readonly mlkemPublicKey?: string;
};

// ── Constants ──

export const CONSTANTS = {
  MAX_MESSAGE_LENGTH: 5000,
  MAX_USERNAME_LENGTH: 30,
  MIN_USERNAME_LENGTH: 1,
  MIN_PASSWORD_LENGTH: 8,
  MAX_PASSWORD_LENGTH: 128,
  MIN_PIN_LENGTH: 4,
  MAX_PIN_LENGTH: 6,
  RATE_LIMIT_MAX: 10,
  MAX_MEDIA_BYTES: 16 * 1024 * 1024,
  // Item 11.1: documents/files ride the same pipeline with a higher cap
  // (mirrors backend MAX_FILE_BYTES; rich media stays MAX_MEDIA_BYTES).
  MAX_FILE_BYTES: 100 * 1024 * 1024,
  // Payloads above this encrypt/upload in 4 MiB chunks (mirrors backend
  // UPLOAD_CHUNK_SIZE; the wire chunk adds the 16-byte GCM tag).
  UPLOAD_CHUNK_SIZE: 4 * 1024 * 1024,
  MAX_CAPTION_LENGTH: 500,
  MAX_ALBUM_ATTACHMENTS: 10,
  // Avatars: re-encoded to 256px JPEG q0.9 client-side (~15-40 KB), so the
  // per-blob cap is far below media (mirrors backend MAX_AVATAR_BYTES).
  MAX_AVATAR_BYTES: 128 * 1024,
  MAX_DISPLAY_NAME_LENGTH: 32,
  MAX_STATUS_LENGTH: 80,
  MAX_GROUP_NAME_LENGTH: 50,
  MAX_GROUP_DESCRIPTION_LENGTH: 256,
  // Item 15.2: self-destruct bounds (mirrors backend).
  MAX_SELF_DESTRUCT_IDLE_DAYS: 365,
  SELF_DESTRUCT_HORIZON_MS: 400 * 24 * 60 * 60 * 1000,
  // Item 14: linked-device policy (mirrors backend).
  MAX_LINKED_DEVICES: 3,
  DEVICE_CERT_LIFETIME_MS: 30 * 24 * 60 * 60 * 1000,
  // Tier-3 C presets, in seconds — the settings UI offers exactly these.
  DISAPPEARING_PRESETS: [0, 86400, 604800, 2592000],
} as const;

// ── Socket event maps ──

export type ClientToServerEvents = {
  'user:join': (payload: {
    readonly username: string;
    readonly deviceId?: string;
    readonly name?: string;
  }) => void;
  'user:register': (payload: RegisterPayload) => void;
  'user:login': (payload: LoginPayload) => void;
  'message:send': (payload: EncryptedMessagePayload) => void;
  'e2ee:public_key': (payload: E2eePublicKeyPayload) => void;
  'e2ee:mlkem_ct': (payload: { readonly to: string; readonly ciphertext: string }) => void;
  'group:create': (payload: {
    readonly name: string;
    readonly members: readonly string[];
    readonly description?: string;
    readonly topology?: CallTopology;
  }) => void;
  'group:update': (payload: GroupUpdatePayload) => void;
  'group:selfdestruct:set': (payload: GroupSelfDestructSetPayload) => void;
  'group:topology': (payload: GroupTopologyPayload) => void;
  'group:persistent:set': (payload: {
    readonly groupId: string;
    readonly persistent: boolean;
  }) => void;
  'group:history': (payload: { readonly groupId: string; readonly since?: number }) => void;
  'group:message:send': (payload: GroupEncryptedPayload) => void;
  'group:member:add': (payload: GroupTargetPayload) => void;
  'group:member:remove': (payload: GroupTargetPayload) => void;
  'group:kick:vote': (payload: GroupTargetPayload) => void;
  'typing:send': (payload: TypingSendPayload) => void;
  'receipt:read': (payload: ReceiptReadPayload) => void;
  'message:react': (payload: MessageReactPayload) => void;
  'message:edit': (payload: MessageEditPayload) => void;
  'message:delete': (payload: MessageDeletePayload) => void;
  'message:pin': (payload: MessagePinPayload) => void;
  'message:star': (payload: {
    readonly messageId: string;
    readonly conversationKey: string;
    readonly starred: boolean;
  }) => void;
  'starred:list': (payload: Record<string, never>) => void;
  'disappearing:set': (payload: DisappearingSetPayload) => void;
  'notif:prefs:set': (payload: {
    readonly conversationKey: string;
    readonly muted: boolean;
    readonly mentionOnly: boolean;
  }) => void;
  'notif:prefs:get': (payload: { readonly conversationKey: string }) => void;
  'call:offer': (payload: { readonly to: string; readonly sdp: string }) => void;
  'call:answer': (payload: { readonly to: string; readonly sdp: string }) => void;
  'call:ice': (payload: { readonly to: string; readonly candidate: string }) => void;
  'call:end': (payload: { readonly to: string }) => void;
  'call:reject': (payload: { readonly to: string }) => void;
  'group_call:join': (payload: GroupCallJoinPayload) => void;
  'group_call:leave': (payload: GroupCallLeavePayload) => void;
  'group_call:offer': (payload: GroupCallOfferPayload) => void;
  'group_call:answer': (payload: GroupCallAnswerPayload) => void;
  'group_call:ice': (payload: GroupCallIcePayload) => void;
  'group_call:sfu_token': (payload: GroupCallSfuTokenPayload) => void;
  'call:chat': (payload: CallChatPayload) => void;
  'group_call:chat': (payload: GroupCallChatPayload) => void;
  'call:hand': (payload: CallHandPayload) => void;
  'group_call:hand': (payload: GroupCallHandPayload) => void;
  'group_call:key': (payload: GroupCallKeyPayload) => void;
  'group:member:promote': (payload: GroupTargetPayload) => void;
  'group:member:demote': (payload: GroupTargetPayload) => void;
  'group:member:role': (payload: GroupRoleSetPayload) => void;
  'group:announce:set': (payload: GroupAnnounceSetPayload) => void;
  'group:invite:create': (payload: GroupInviteCreatePayload) => void;
  'group:invite:list': (payload: GroupInviteListPayload) => void;
  'group:invite:revoke': (payload: GroupInviteRevokePayload) => void;
  'group:join': (payload: GroupJoinPayload) => void;
  'group:join:requests': (payload: GroupJoinRequestsPayload) => void;
  'group:join:decide': (payload: GroupJoinDecidePayload) => void;
  'report:send': (payload: ReportSendPayload) => void;
  'message:redact': (payload: MessageDeletePayload) => void;
  'group:kick:reset': (payload: GroupTargetPayload) => void;
  'poll:vote': (payload: PollVotePayload) => void;
  'poll:close': (payload: PollClosePayload) => void;
  'profile:update': (payload: ProfileUpdatePayload) => void;
  'device:list': () => void;
  'device:revoke': (payload: DeviceRevokePayload) => void;
  'device:pair:create': (payload: DevicePairCreatePayload) => void;
  'device:pair:accept': (payload: DevicePairAcceptPayload) => void;
  'device:pair:approve': (payload: DevicePairApprovePayload) => void;
  'device:pair:deny': (payload: DevicePairDenyPayload) => void;
  'device:pair:status': (payload: DevicePairStatusPayload) => void;
  'device:login': (payload: DeviceLoginPayload) => void;
  'push:register': (payload: PushRegisterPayload) => void;
  'push:set': (payload: PushSetPayload) => void;
  'auth:logout': (payload: AuthLogoutPayload) => void;
};

export type ServerToClientEvents = {
  'user:joined': (payload: UserInfo) => void;
  'user:left': (payload: { readonly userId: string; readonly username: string }) => void;
  private_message: (payload: PrivateMessage) => void;
  delivery_failed: (payload: DeliveryResult) => void;
  message_rejected: (payload: { readonly reason: string }) => void;
  active_users: (payload: readonly UserInfo[]) => void;
  'presence:update': (payload: { readonly userId: string; readonly lastActiveAt: number }) => void;
  active_groups: (payload: readonly GroupInfo[]) => void;
  error: (payload: { readonly message: string }) => void;
  register_success: (payload: RegisterResult) => void;
  register_error: (payload: RegisterResult) => void;
  login_success: (payload: LoginResult) => void;
  login_error: (payload: LoginResult) => void;
  'e2ee:public_key': (payload: E2eePublicKeyRelay) => void;
  'e2ee:mlkem_ct': (payload: {
    readonly from: string;
    readonly fromUsername: string;
    readonly ciphertext: string;
  }) => void;
  'group:created': (payload: GroupInfo) => void;
  'group:created_error': (payload: { readonly message: string }) => void;
  'group:updated': (payload: GroupUpdatedPayload) => void;
  'group:selfdestruct:changed': (payload: GroupSelfDestructChangedPayload) => void;
  'group:deleted': (payload: GroupDeletedPayload) => void;
  'group:invite:created': (payload: GroupInviteCreatedPayload) => void;
  'group:invite:list:result': (payload: GroupInviteListResultPayload) => void;
  'group:joined': (payload: GroupJoinResultPayload) => void;
  'group:join:error': (payload: GroupJoinErrorPayload) => void;
  'group:join:requested': (payload: GroupJoinRequestedPayload) => void;
  'group:join:requests:result': (payload: GroupJoinRequestsResultPayload) => void;
  'group:join:decided': (payload: GroupJoinDecidedPayload) => void;
  'report:acked': (payload: ReportAckedPayload) => void;
  'group:history:result': (payload: {
    readonly groupId: string;
    readonly messages: readonly {
      readonly groupId: string;
      readonly id: string;
      readonly from: string;
      readonly fromUsername: string;
      readonly ciphertexts: readonly {
        readonly to: string;
        readonly ciphertext: string;
        readonly iv: string;
      }[];
      readonly timestamp: number;
      readonly expiresAt: number | null;
    }[];
  }) => void;
  'group:message': (payload: GroupMessage) => void;
  'group:message_delivery_failed': (payload: { readonly message: string }) => void;
  'users:directory': (usernames: readonly string[]) => void;
  'group:member:removed': (payload: GroupMemberRemovedPayload) => void;
  'group:kick:tally': (payload: KickTally) => void;
  'media:token': (payload: MediaTokenPayload) => void;
  'typing:changed': (payload: TypingChangedPayload) => void;
  'receipt:read': (payload: ReceiptReadRelay) => void;
  'message:reacted': (payload: MessageReactedPayload) => void;
  'message:edited': (payload: MessageEditedPayload) => void;
  'message:deleted': (payload: MessageDeletedPayload) => void;
  'message:pinned': (payload: MessagePinnedPayload) => void;
  'starred:result': (payload: { readonly ids: readonly string[] }) => void;
  'disappearing:changed': (payload: DisappearingChangedPayload) => void;
  'notif:prefs:result': (payload: {
    readonly conversationKey: string;
    readonly muted: boolean;
    readonly mentionOnly: boolean;
  }) => void;
  notice: (payload: NoticePayload) => void;
  'call:offer': (payload: {
    readonly from: string;
    readonly fromUsername: string;
    readonly sdp: string;
  }) => void;
  'call:answer': (payload: {
    readonly from: string;
    readonly fromUsername: string;
    readonly sdp: string;
  }) => void;
  'call:ice': (payload: {
    readonly from: string;
    readonly fromUsername: string;
    readonly candidate: string;
  }) => void;
  'call:end': (payload: { readonly from: string; readonly fromUsername: string }) => void;
  'call:reject': (payload: { readonly from: string; readonly fromUsername: string }) => void;
  'group_call:roster': (payload: GroupCallRosterPayload) => void;
  'group_call:joined': (payload: GroupCallJoinedPayload) => void;
  'group_call:left': (payload: GroupCallLeftPayload) => void;
  'group_call:offer': (payload: GroupCallOfferRelay) => void;
  'group_call:answer': (payload: GroupCallAnswerRelay) => void;
  'group_call:ice': (payload: GroupCallIceRelay) => void;
  'group_call:sfu_credentials': (payload: SfuCredentialsPayload) => void;
  'call:chat': (payload: CallChatRelay) => void;
  'group_call:chat': (payload: GroupCallChatRelay) => void;
  'call:hand': (payload: CallHandRelay) => void;
  'group_call:hand': (payload: GroupCallHandRelay) => void;
  'group_call:key': (payload: GroupCallKeyRelay) => void;
  'group_call:hand_state': (payload: GroupCallHandStatePayload) => void;
  'poll:voted': (payload: PollVotedPayload) => void;
  'poll:closed': (payload: PollClosedPayload) => void;
  'profile:updated': (payload: ProfileUpdatedPayload) => void;
  'device:list:result': (payload: DeviceListResultPayload) => void;
  'device:revoked': (payload: DeviceRevokedPayload) => void;
  'device:pair:created': (payload: DevicePairCreatedPayload) => void;
  'device:pair:accepted': (payload: DevicePairAcceptedPayload) => void;
  'device:pair:request': (payload: DevicePairRequestPayload) => void;
  'device:pair:approved': (payload: DevicePairApprovedPayload) => void;
  'device:pair:denied': (payload: DevicePairDeniedPayload) => void;
  'device:pair:status:result': (payload: DevicePairStatusResultPayload) => void;
  'device:login_success': (payload: DeviceLoginSuccessPayload) => void;
  'device:login_error': (payload: DeviceLoginErrorPayload) => void;
  'push:result': (payload: PushResultPayload) => void;
};

// ── Event name map ──

export const EVENTS = {
  CLIENT: {
    USER_JOIN: 'user:join',
    MESSAGE_SEND: 'message:send',
    USER_REGISTER: 'user:register',
    USER_LOGIN: 'user:login',
    E2EE_PUBLIC_KEY: 'e2ee:public_key',
    E2EE_MLKEM_CT: 'e2ee:mlkem_ct',
    GROUP_CREATE: 'group:create',
    GROUP_UPDATE: 'group:update',
    GROUP_SELFDESTRUCT_SET: 'group:selfdestruct:set',
    GROUP_TOPOLOGY: 'group:topology',
    GROUP_PERSISTENT_SET: 'group:persistent:set',
    GROUP_HISTORY: 'group:history',
    GROUP_MESSAGE_SEND: 'group:message:send',
    GROUP_MEMBER_ADD: 'group:member:add',
    GROUP_MEMBER_REMOVE: 'group:member:remove',
    GROUP_KICK_VOTE: 'group:kick:vote',
    TYPING_SEND: 'typing:send',
    RECEIPT_READ: 'receipt:read',
    MESSAGE_REACT: 'message:react',
    MESSAGE_EDIT: 'message:edit',
    MESSAGE_DELETE: 'message:delete',
    MESSAGE_PIN: 'message:pin',
    MESSAGE_STAR: 'message:star',
    STARRED_LIST: 'starred:list',
    DISAPPEARING_SET: 'disappearing:set',
    NOTIF_PREFS_SET: 'notif:prefs:set',
    NOTIF_PREFS_GET: 'notif:prefs:get',
    CALL_OFFER: 'call:offer',
    CALL_ANSWER: 'call:answer',
    CALL_ICE: 'call:ice',
    CALL_END: 'call:end',
    CALL_REJECT: 'call:reject',
    GROUP_CALL_JOIN: 'group_call:join',
    GROUP_CALL_LEAVE: 'group_call:leave',
    GROUP_CALL_OFFER: 'group_call:offer',
    GROUP_CALL_ANSWER: 'group_call:answer',
    GROUP_CALL_ICE: 'group_call:ice',
    GROUP_CALL_SFU_TOKEN: 'group_call:sfu_token',
    CALL_CHAT: 'call:chat',
    GROUP_CALL_CHAT: 'group_call:chat',
    CALL_HAND: 'call:hand',
    GROUP_CALL_HAND: 'group_call:hand',
    GROUP_CALL_KEY: 'group_call:key',
    GROUP_MEMBER_PROMOTE: 'group:member:promote',
    GROUP_MEMBER_DEMOTE: 'group:member:demote',
    GROUP_MEMBER_ROLE: 'group:member:role',
    GROUP_ANNOUNCE_SET: 'group:announce:set',
    GROUP_INVITE_CREATE: 'group:invite:create',
    GROUP_INVITE_LIST: 'group:invite:list',
    GROUP_INVITE_REVOKE: 'group:invite:revoke',
    GROUP_JOIN: 'group:join',
    GROUP_JOIN_REQUESTS: 'group:join:requests',
    GROUP_JOIN_DECIDE: 'group:join:decide',
    REPORT_SEND: 'report:send',
    MESSAGE_REDACT: 'message:redact',
    GROUP_KICK_RESET: 'group:kick:reset',
    POLL_VOTE: 'poll:vote',
    POLL_CLOSE: 'poll:close',
    PROFILE_UPDATE: 'profile:update',
    DEVICE_LIST: 'device:list',
    DEVICE_REVOKE: 'device:revoke',
    DEVICE_PAIR_CREATE: 'device:pair:create',
    DEVICE_PAIR_ACCEPT: 'device:pair:accept',
    DEVICE_PAIR_APPROVE: 'device:pair:approve',
    DEVICE_PAIR_DENY: 'device:pair:deny',
    DEVICE_PAIR_STATUS: 'device:pair:status',
    DEVICE_LOGIN: 'device:login',
    PUSH_REGISTER: 'push:register',
    PUSH_SET: 'push:set',
    AUTH_LOGOUT: 'auth:logout',
  },
  SERVER: {
    USER_JOINED: 'user:joined',
    USER_LEFT: 'user:left',
    PRIVATE_MESSAGE: 'private_message',
    DELIVERY_FAILED: 'delivery_failed',
    MESSAGE_REJECTED: 'message_rejected',
    ACTIVE_USERS: 'active_users',
    PRESENCE_UPDATE: 'presence:update',
    ACTIVE_GROUPS: 'active_groups',
    ERROR: 'error',
    REGISTER_SUCCESS: 'register_success',
    REGISTER_ERROR: 'register_error',
    LOGIN_SUCCESS: 'login_success',
    LOGIN_ERROR: 'login_error',
    E2EE_PUBLIC_KEY: 'e2ee:public_key',
    E2EE_MLKEM_CT: 'e2ee:mlkem_ct',
    GROUP_CREATED: 'group:created',
    GROUP_CREATED_ERROR: 'group:created_error',
    GROUP_UPDATED: 'group:updated',
    GROUP_SELFDESTRUCT_CHANGED: 'group:selfdestruct:changed',
    GROUP_DELETED: 'group:deleted',
    GROUP_INVITE_CREATED: 'group:invite:created',
    GROUP_INVITE_LIST_RESULT: 'group:invite:list:result',
    GROUP_JOIN_RESULT: 'group:joined',
    GROUP_JOIN_ERROR: 'group:join:error',
    GROUP_JOIN_REQUESTED: 'group:join:requested',
    GROUP_JOIN_REQUESTS_RESULT: 'group:join:requests:result',
    GROUP_JOIN_DECIDED: 'group:join:decided',
    REPORT_ACKED: 'report:acked',
    GROUP_HISTORY_RESULT: 'group:history:result',
    GROUP_MESSAGE: 'group:message',
    GROUP_MESSAGE_DELIVERY_FAILED: 'group:message_delivery_failed',
    USERS_DIRECTORY: 'users:directory',
    GROUP_MEMBER_REMOVED: 'group:member:removed',
    GROUP_KICK_TALLY: 'group:kick:tally',
    MEDIA_TOKEN: 'media:token',
    TYPING_CHANGED: 'typing:changed',
    RECEIPT_READ: 'receipt:read',
    MESSAGE_REACTED: 'message:reacted',
    MESSAGE_EDITED: 'message:edited',
    MESSAGE_DELETED: 'message:deleted',
    MESSAGE_PINNED: 'message:pinned',
    STARRED_RESULT: 'starred:result',
    DISAPPEARING_CHANGED: 'disappearing:changed',
    NOTIF_PREFS_RESULT: 'notif:prefs:result',
    NOTICE: 'notice',
    CALL_OFFER: 'call:offer',
    CALL_ANSWER: 'call:answer',
    CALL_ICE: 'call:ice',
    CALL_END: 'call:end',
    CALL_REJECT: 'call:reject',
    GROUP_CALL_ROSTER: 'group_call:roster',
    GROUP_CALL_JOINED: 'group_call:joined',
    GROUP_CALL_LEFT: 'group_call:left',
    GROUP_CALL_OFFER: 'group_call:offer',
    GROUP_CALL_ANSWER: 'group_call:answer',
    GROUP_CALL_ICE: 'group_call:ice',
    GROUP_CALL_SFU_CREDENTIALS: 'group_call:sfu_credentials',
    CALL_CHAT: 'call:chat',
    GROUP_CALL_CHAT: 'group_call:chat',
    CALL_HAND: 'call:hand',
    GROUP_CALL_HAND: 'group_call:hand',
    GROUP_CALL_KEY: 'group_call:key',
    GROUP_CALL_HAND_STATE: 'group_call:hand_state',
    POLL_VOTED: 'poll:voted',
    POLL_CLOSED: 'poll:closed',
    PROFILE_UPDATED: 'profile:updated',
    DEVICE_LIST_RESULT: 'device:list:result',
    DEVICE_REVOKED: 'device:revoked',
    DEVICE_PAIR_CREATED: 'device:pair:created',
    DEVICE_PAIR_ACCEPTED: 'device:pair:accepted',
    DEVICE_PAIR_REQUEST: 'device:pair:request',
    DEVICE_PAIR_APPROVED: 'device:pair:approved',
    DEVICE_PAIR_DENIED: 'device:pair:denied',
    DEVICE_PAIR_STATUS_RESULT: 'device:pair:status:result',
    DEVICE_LOGIN_SUCCESS: 'device:login_success',
    DEVICE_LOGIN_ERROR: 'device:login_error',
    PUSH_RESULT: 'push:result',
  },
} as const;
