// ── Branded primitives ────────────────────────────────────────────────

declare const brand: unique symbol;

export type Brand<T, B extends string> = T & { readonly [brand]: B };

export type UserId = Brand<string, 'UserId'>;
export type SocketId = Brand<string, 'SocketId'>;

export function UserId(value: string): UserId {
  return value as UserId;
}
export function SocketId(value: string): SocketId {
  return value as SocketId;
}

export type PasswordHash = Brand<string, 'PasswordHash'>;
export type PinHash = Brand<string, 'PinHash'>;
export type GroupId = Brand<string, 'GroupId'>;

export function GroupId(value: string): GroupId {
  return value as GroupId;
}

// ── Domain types ──────────────────────────────────────────────────────

export type UserInfo = {
  readonly userId: UserId;
  readonly username: string;
  readonly socketId: SocketId;
  readonly joinedAt: number;
  // Last time the user's socket sent any event; stamped on at emit time.
  readonly lastActiveAt?: number;
  // Profile fields are stamped on at emit time from the in-memory store.
  readonly displayName?: string;
  readonly status?: string;
};

export type PresenceUpdatePayload = {
  readonly userId: UserId;
  readonly lastActiveAt: number;
};

export type Account = {
  readonly userId: UserId;
  readonly username: string;
  readonly passwordHash: PasswordHash;
  readonly pinHash: PinHash | undefined;
  readonly createdAt: number;
};

export type SocketData = {
  readonly userId: UserId;
  readonly username: string;
  readonly authenticated: boolean;
};

// ── Payload types ─────────────────────────────────────────────────────

export type UserJoinPayload = {
  readonly username: string;
  // Item 14: clients persist a device id and attach it to every auth so the
  // server can track sessions per device (same-device re-login replaces that
  // device's session; absent = legacy kick-everything behavior).
  readonly deviceId?: string;
  readonly name?: string;
};

export type UserLeftPayload = {
  readonly userId: UserId;
  readonly username: string;
};

export type EncryptedMessagePayload = {
  readonly id: string;
  readonly to: string;
  readonly ciphertext: string;
  readonly iv: string;
};

export type E2eePublicKeyPayload = {
  readonly to: string;
  readonly publicKey: string;
  readonly mlkemPublicKey?: string | undefined;
};

export type E2eePublicKeyRelay = {
  readonly from: UserId;
  readonly fromUsername: string;
  readonly publicKey: string;
  readonly mlkemPublicKey?: string | undefined;
};

export type MlkemCiphertextPayload = {
  readonly to: string;
  readonly ciphertext: string;
};

export type MlkemCiphertextRelay = {
  readonly from: UserId;
  readonly fromUsername: string;
  readonly ciphertext: string;
};

// ── Tier-8 call signaling payloads ──
export type CallOfferPayload = { readonly to: string; readonly sdp: string };
export type CallAnswerPayload = { readonly to: string; readonly sdp: string };
export type CallIcePayload = { readonly to: string; readonly candidate: string };
export type CallEndPayload = { readonly to: string };
export type CallRejectPayload = { readonly to: string };

export type CallOfferRelay = {
  readonly from: UserId;
  readonly fromUsername: string;
  readonly sdp: string;
};
export type CallAnswerRelay = {
  readonly from: UserId;
  readonly fromUsername: string;
  readonly sdp: string;
};
export type CallIceRelay = {
  readonly from: UserId;
  readonly fromUsername: string;
  readonly candidate: string;
};
export type CallEndRelay = { readonly from: UserId; readonly fromUsername: string };
export type CallRejectRelay = { readonly from: UserId; readonly fromUsername: string };

// ── Group call signaling payloads ──
// Group calls reuse the 1:1 SDP/ICE wire shapes but carry the room they
// belong to, so relays stay scoped to one group.
export type GroupTopologyPayload = {
  readonly groupId: string;
  readonly topology: CallTopology;
};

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

export type GroupCallPeer = {
  readonly userId: UserId;
  readonly username: string;
};

export type GroupCallRosterPayload = {
  readonly groupId: string;
  readonly peers: readonly GroupCallPeer[];
  // Item 13: users with a raised hand, snapshot for joiners. Only raised
  // entries appear (absent = hand down).
  readonly hands: Readonly<Record<string, boolean>>;
};

export type GroupCallJoinedPayload = {
  readonly groupId: string;
  readonly from: UserId;
  readonly fromUsername: string;
};

export type GroupCallLeftPayload = {
  readonly groupId: string;
  readonly from: UserId;
  readonly fromUsername: string;
};

export type GroupCallOfferRelay = {
  readonly groupId: string;
  readonly from: UserId;
  readonly fromUsername: string;
  readonly sdp: string;
};

export type GroupCallAnswerRelay = {
  readonly groupId: string;
  readonly from: UserId;
  readonly fromUsername: string;
  readonly sdp: string;
};

export type GroupCallIceRelay = {
  readonly groupId: string;
  readonly from: UserId;
  readonly fromUsername: string;
  readonly candidate: string;
};

export type SfuCredentialsPayload = {
  readonly groupId: string;
  readonly url: string;
  readonly token: string;
};

// ── Item 13: in-call chat, raise-hand, SFU E2EE key relay ──
// Call chat and the SFU key ride the same pairwise ciphertext shape as
// messages; the server relays them verbatim and never stores either.
export type CallChatPayload = {
  readonly to: string;
  readonly ciphertext: string;
  readonly iv: string;
};
export type CallChatRelay = {
  readonly from: UserId;
  readonly fromUsername: string;
  readonly ciphertext: string;
  readonly iv: string;
  readonly at: number;
};

export type GroupCallCiphertextEntry = {
  readonly to: string;
  readonly ciphertext: string;
  readonly iv: string;
};

export type GroupCallChatPayload = {
  readonly groupId: string;
  readonly ciphertexts: readonly GroupCallCiphertextEntry[];
};
export type GroupCallChatRelay = {
  readonly groupId: string;
  readonly from: UserId;
  readonly fromUsername: string;
  readonly ciphertexts: readonly GroupCallCiphertextEntry[];
  readonly at: number;
};

export type CallHandPayload = {
  readonly to: string;
  readonly raised: boolean;
};
export type CallHandRelay = {
  readonly from: UserId;
  readonly fromUsername: string;
  readonly raised: boolean;
};

export type GroupCallHandPayload = {
  readonly groupId: string;
  readonly raised: boolean;
};
export type GroupCallHandRelay = {
  readonly groupId: string;
  readonly from: UserId;
  readonly fromUsername: string;
  readonly raised: boolean;
};

// Transient SFU media-key distribution (13.2): relay-only, never stored.
export type GroupCallKeyPayload = {
  readonly groupId: string;
  readonly ciphertexts: readonly GroupCallCiphertextEntry[];
};
export type GroupCallKeyRelay = {
  readonly groupId: string;
  readonly from: UserId;
  readonly fromUsername: string;
  readonly ciphertexts: readonly GroupCallCiphertextEntry[];
  readonly at: number;
};

// Snapshot handed to SFU joiners right after sfu_credentials (mesh joiners
// get the same data inside group_call:roster).
export type GroupCallHandStatePayload = {
  readonly groupId: string;
  readonly hands: Readonly<Record<string, boolean>>;
};

export type RegisterPayload = {
  readonly username: string;
  readonly password: string;
  readonly pin?: string;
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

// ── Item 14: devices, pairing, push ────────────────────────────────────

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
  // Fresh ECDSA P-256 pubkey (raw base64) generated by the creating device
  // for THIS pairing; approve signatures must verify against it.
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
  // The approver serializes the certificate itself and signs the EXACT string
  // (ECDSA P-256, raw r||s base64url); the server verifies against the
  // signing pubkey captured at pair:create, then parses the string.
  readonly cert: string;
  readonly sig: string;
  // E2EE session export encrypted to the secondary's encPub (opaque relay).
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
  // ECDSA P-256 over `sk-device-login:v1:${deviceId}:${ts}` (raw r||s
  // base64url). Proves possession of the linked device's signing key; the
  // server stores no reusable secret for the device.
  readonly sig: string;
};

export type DeviceLoginSuccessPayload = {
  readonly userId: UserId;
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

export type PushResultPayload = {
  readonly ok: boolean;
  readonly error?: string;
};

export type PrivateMessage = {
  readonly from: UserId;
  readonly fromUsername: string;
  readonly to: UserId;
  readonly toUsername: string;
  readonly id: string;
  readonly ciphertext: string;
  readonly iv: string;
  readonly timestamp: number;
};

export type MessageRejectedPayload = {
  readonly reason: string;
};

export type MediaTokenPayload = {
  readonly token: string; // 64 lowercase hex chars (32 random bytes)
};

export type ErrorPayload = {
  readonly message: string;
};

export type GroupErrorPayload = {
  readonly message: string;
};

// ── Group types ──────────────────────────────────────────────────────

// Item 12.2: fixed roles. The creator is the immutable owner; admins grant
// and revoke moderators; moderators delete and invite but never promote.
export type GroupRole = 'owner' | 'admin' | 'moderator' | 'member';

export type GroupMember = {
  readonly userId: UserId;
  readonly username: string;
  readonly isAdmin: boolean;
  // Derived on emit/store load: owner = creator, admin = isAdmin, else member.
  readonly role: GroupRole;
  // Profile fields are stamped on at emit time from the in-memory store.
  readonly displayName?: string;
  readonly status?: string;
};

// Mesh keeps media peer-to-peer; SFU forwards it through the media server.
// The choice is per room and admin-controlled.
export type CallTopology = 'mesh' | 'sfu';

export type GroupInfo = {
  readonly groupId: GroupId;
  readonly name: string;
  readonly description: string;
  readonly disappearing: number;
  readonly persistent: boolean;
  readonly topology: CallTopology;
  // Item 12.3: announce channel — only owner/admin may send when set.
  readonly announceOnly: boolean;
  readonly members: readonly GroupMember[];
  readonly createdBy: UserId;
  readonly createdAt: number;
  // Item 15.2: self-destruct. `destroyAt` is a fixed epoch-ms deadline,
  // `idleDays` an inactivity window; null = off. `lastActivityAt` is bumped
  // on group create and every group message send — it feeds the idle rule.
  // Group rows are memory-only (existing behavior), so these travel with
  // the row and vanish with it.
  readonly destroyAt?: number | null;
  readonly idleDays?: number | null;
  readonly lastActivityAt?: number;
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
  readonly from: UserId;
  readonly fromUsername: string;
  readonly id: string;
  readonly ciphertexts: readonly {
    readonly to: string;
    readonly ciphertext: string;
    readonly iv: string;
  }[];
  readonly timestamp: number;
};

export type GroupTargetPayload = {
  readonly groupId: string;
  readonly username: string;
};

export type GroupMemberRemovedPayload = {
  readonly groupId: string;
  readonly username: string;
  readonly reason: 'removed' | 'kicked';
};

export type KickTallyPayload = {
  readonly groupId: string;
  readonly username: string;
  readonly votes: readonly string[];
  readonly required: number;
  readonly status: 'active' | 'passed' | 'expired';
  readonly expiresAt: number;
};

// ── Item 12: invites, joins, roles, announce, reports ────────────────

// Invite metadata only — the key material (plaintext or hash) is never
// echoed back; links are built client-side and unrecoverable by the server.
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

export type GroupJoinErrorReason =
  | 'invalid_key'
  | 'expired'
  | 'revoked'
  | 'exhausted'
  | 'full'
  | 'rate_limited';

export type GroupJoinErrorPayload = {
  readonly reason: GroupJoinErrorReason;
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

// ── Tier-1 relay payloads ─────────────────────────────────────────────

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
  // Declared author of the target message (item 12.2): required for group
  // deletes by non-moderators — the server cannot know authorship of
  // ephemeral ciphertext, so it checks the claim against the sender.
  readonly from?: string;
};

// Item 12.3 polls v2: exactly one ballot shape rides the relay — a single
// option, a multi-choice set, or a ranked partial permutation. The server
// validates shape only; tallying stays client-side.
export type PollVotePayload = {
  readonly pollId: string;
  readonly to?: string;
  readonly groupId?: string;
  readonly option?: number;
  readonly options?: readonly number[];
  readonly order?: readonly number[];
};

export type PollClosePayload = {
  readonly pollId: string;
  readonly to?: string;
  readonly groupId?: string;
};

export type ProfileUpdatePayload = {
  readonly displayName: string;
  readonly status: string;
};

export type TypingChangedPayload = {
  readonly from: UserId;
  readonly fromUsername: string;
  readonly to?: string;
  readonly groupId?: string;
  readonly active: boolean;
};

export type ReceiptReadRelay = {
  readonly from: UserId;
  readonly fromUsername: string;
  readonly upTo: number;
};

export type MessageReactedPayload = {
  readonly from: UserId;
  readonly fromUsername: string;
  readonly to?: string;
  readonly groupId?: string;
  readonly targetId: string;
  readonly emoji: string;
  readonly active: boolean;
  readonly timestamp: number;
};

export type MessageEditedPayload = {
  readonly from: UserId;
  readonly fromUsername: string;
  readonly to?: string;
  readonly groupId?: string;
  readonly targetId: string;
  readonly ciphertext: string;
  readonly iv: string;
  readonly timestamp: number;
};

export type MessageDeletedPayload = {
  readonly from: UserId;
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

// Same fields as the send payload plus the acting username, mirroring how
// message:reacted carries the reactor.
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

// ── Tier-3 payloads ───────────────────────────────────────────────────

export type GroupUpdatePayload = {
  readonly groupId: string;
  readonly name?: string;
  readonly description?: string;
};

// Full-state apply: both fields travel together so clients overwrite the
// pair and ignore groups they do not know.
export type GroupPersistentPayload = {
  readonly groupId: string;
  readonly persistent: boolean;
};

export type GroupHistoryPayload = {
  readonly groupId: string;
  readonly since?: number;
};

export type GroupHistoryResultPayload = {
  readonly groupId: string;
  readonly messages: readonly {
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
};

export type GroupUpdatedPayload = {
  readonly groupId: string;
  readonly name: string;
  readonly description: string;
  readonly topology: CallTopology;
  readonly persistent?: boolean;
  readonly u: string;
  readonly timestamp: number;
};

// Item 15.2: self-destruct set (client → server) and its full-state
// broadcast. `null`/0 clears a rule; at least one field must be present.
export type GroupSelfDestructSetPayload = {
  readonly groupId: string;
  readonly destroyAt?: number | null;
  readonly idleDays?: number | null;
};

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

export type MessagePinPayload = {
  readonly to?: string;
  readonly groupId?: string;
  readonly targetId: string;
  readonly pinned: boolean;
};

export type MessageStarPayload = {
  readonly messageId: string;
  readonly conversationKey: string;
  readonly starred: boolean;
};

export type StarredListPayload = {
  readonly userId?: string;
};

// `auth:logout` — fire-and-forget: revoke this socket's media token before
// the client disconnects. Empty strict payload.
export type AuthLogoutPayload = Record<string, never>;

export type StarredResultPayload = {
  readonly ids: readonly string[];
};

export type MessagePinnedPayload = {
  readonly targetId: string;
  readonly pinned: boolean;
  readonly u: string;
  readonly to?: string;
  readonly groupId?: string;
};

export type NotifPrefsSetPayload = {
  readonly conversationKey: string;
  readonly muted: boolean;
  readonly mentionOnly: boolean;
};

export type NotifPrefsResultPayload = {
  readonly conversationKey: string;
  readonly muted: boolean;
  readonly mentionOnly: boolean;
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

// ── Tier-4 payloads ───────────────────────────────────────────────────

export type NoticePayload = {
  readonly message: string;
};

export type TombstoneEntry = {
  readonly messageId: string;
  readonly timestamp: number;
  readonly groupId?: string;
  readonly to?: string;
};

// ── Discriminated unions ──────────────────────────────────────────────

export type ValidationResult<T> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly errors: readonly string[] };

export type RateLimitResult =
  | { readonly allowed: true; readonly remaining: number }
  | { readonly allowed: false; readonly retryAfterMs: number };

export type DeliveryResult =
  | { readonly delivered: true }
  | {
      readonly delivered: false;
      readonly reason: 'user_disconnected' | 'user_not_found';
      readonly to: string;
    };

export type DeliveryFailedPayload = Extract<DeliveryResult, { readonly delivered: false }>;

export type RegisterResult =
  | { readonly kind: 'register_success'; readonly userId: UserId; readonly username: string }
  | {
      readonly kind: 'register_error';
      readonly reason: 'username_taken' | 'validation_failed' | 'rate_limited' | 'internal_error';
    };

export type LoginResult =
  | { readonly kind: 'login_success'; readonly userId: UserId; readonly username: string }
  | {
      readonly kind: 'login_error';
      readonly reason:
        | 'invalid_credentials'
        | 'pin_required'
        | 'pin_invalid'
        | 'validation_failed'
        | 'rate_limited'
        | 'internal_error';
    };

// ── Constants ─────────────────────────────────────────────────────────

export const CONSTANTS = {
  MAX_MESSAGE_LENGTH: 5000,
  MAX_CIPHERTEXT_LENGTH: 30_000,
  MAX_IV_LENGTH: 64,
  MAX_PUBLIC_KEY_LENGTH: 4096,
  MAX_GROUP_CIPHERTEXTS: 100,
  USER_STALE_TIMEOUT_MS: 30_000,
  PRESENCE_BROADCAST_INTERVAL_MS: 10_000,
  RATE_LIMIT_MAX: 10,
  RATE_LIMIT_WINDOW_MS: 1_000,
  MAX_USERNAME_LENGTH: 30,
  MIN_USERNAME_LENGTH: 1,
  DEFAULT_PORT: 3000,
  MIN_PASSWORD_LENGTH: 8,
  MAX_PASSWORD_LENGTH: 128,
  MIN_PIN_LENGTH: 4,
  MAX_PIN_LENGTH: 6,
  MAX_GROUP_NAME_LENGTH: 50,
  MAX_GROUP_DESCRIPTION_LENGTH: 256,
  MAX_GROUP_MEMBERS: 50,
  DISAPPEARING_PRESETS: [0, 86400, 604800, 2592000],
  KICK_VOTE_TTL_MS: 60_000,
  MAX_MEDIA_BYTES: 16 * 1024 * 1024,
  MAX_MEDIA_TOTAL_BYTES: 512 * 1024 * 1024,
  MAX_MEDIA_FILES: 1000,
  // Item 11: documents/files ride the same opaque-blob path with a higher
  // env-capped ceiling (rich media stays MAX_MEDIA_BYTES, client-enforced —
  // the server never parses types, so this is the global upload bound).
  MAX_FILE_BYTES: 100 * 1024 * 1024,
  // Per-room blob quota; rooms without a claim count to the global bucket.
  MAX_ROOM_MEDIA_BYTES: 256 * 1024 * 1024,
  // Chunked upload sessions (files > 4 MiB): bounds + lifecycle.
  UPLOAD_CHUNK_SIZE: 4 * 1024 * 1024,
  MAX_UPLOAD_CHUNK_BYTES: 8 * 1024 * 1024,
  MAX_UPLOAD_CHUNKS: 512,
  UPLOAD_SESSION_IDLE_MS: 60 * 60 * 1000,
  MAX_UPLOAD_SESSIONS_PER_USER: 2,
  MAX_PENDING_UPLOAD_BYTES: 512 * 1024 * 1024,
  MEDIA_TTL_MS: 24 * 60 * 60 * 1000,
  MEDIA_SWEEP_INTERVAL_MS: 30_000,
  MEDIA_TOKEN_TTL_MS: 24 * 60 * 60 * 1000,
  // Avatars: E2EE blobs re-encoded to <=256px client-side (~15-40 KB JPEG),
  // so the per-blob cap is far below media; blobs live 30 days because a
  // profile picture outlives a message window.
  MAX_AVATAR_BYTES: 128 * 1024,
  AVATAR_TTL_MS: 30 * 24 * 60 * 60 * 1000,
  AVATAR_TOTAL_BYTES: 64 * 1024 * 1024,
  AVATAR_FILES: 1000,
  MAX_EMOJI_LENGTH: 16,
  MAX_DISPLAY_NAME_LENGTH: 32,
  MAX_STATUS_LENGTH: 80,
  RECEIPT_UP_TO_FUTURE_MS: 60_000,
  TYPING_DEBOUNCE_MS: 3_000,
  TOMBSTONE_CAP: 1000,
  TOMBSTONE_TTL_MS: 24 * 60 * 60 * 1000,
  TOMBSTONE_SWEEP_INTERVAL_MS: 30_000,
  // Item 15.2: self-destruct — the sweeper runs from boot at this cadence;
  // idle windows are capped at a year and deadlines at 400 days ahead
  // (deadlines in the past are valid: they purge on the next sweep).
  SELF_DESTRUCT_SWEEP_INTERVAL_MS: 1_000,
  MAX_SELF_DESTRUCT_IDLE_DAYS: 365,
  SELF_DESTRUCT_HORIZON_MS: 400 * 24 * 60 * 60 * 1000,
  // Mesh calls fan out every stream to every peer, so the room size is capped
  // where upload bandwidth stops being the bottleneck; larger rooms use SFU.
  MAX_MESH_CALL_PARTICIPANTS: 6,
  // Item 14: devices + pairing + push bounds.
  MAX_DEVICE_ID_LENGTH: 64,
  MAX_DEVICE_NAME_LENGTH: 64,
  MAX_LINKED_DEVICES: 3,
  PAIRING_TTL_MS: 10 * 60_000,
  PAIRING_CODE_LENGTH: 8,
  DEVICE_LOGIN_SKEW_MS: 120_000,
  DEVICE_CERT_LIFETIME_MS: 30 * 24 * 60 * 60 * 1000,
  MAX_PAIR_KEY_BLOB_BYTES: 264 * 1024,
  MAX_PUSH_TOKEN_LENGTH: 512,
} as const;

// ── Event name map ────────────────────────────────────────────────────

export const EVENTS = {
  CLIENT: {
    USER_JOIN: 'user:join',
    MESSAGE_SEND: 'message:send',
    TYPING_SEND: 'typing:send',
    RECEIPT_READ: 'receipt:read',
    MESSAGE_REACT: 'message:react',
    MESSAGE_EDIT: 'message:edit',
    MESSAGE_DELETE: 'message:delete',
    POLL_VOTE: 'poll:vote',
    POLL_CLOSE: 'poll:close',
    PROFILE_UPDATE: 'profile:update',
    E2EE_PUBLIC_KEY: 'e2ee:public_key',
    E2EE_MLKEM_CT: 'e2ee:mlkem_ct',
    CALL_OFFER: 'call:offer',
    CALL_ANSWER: 'call:answer',
    CALL_ICE: 'call:ice',
    CALL_END: 'call:end',
    CALL_REJECT: 'call:reject',
    USER_REGISTER: 'user:register',
    USER_LOGIN: 'user:login',
    GROUP_CREATE: 'group:create',
    GROUP_UPDATE: 'group:update',
    GROUP_SELFDESTRUCT_SET: 'group:selfdestruct:set',
    GROUP_MEMBER_ADD: 'group:member:add',
    GROUP_MEMBER_REMOVE: 'group:member:remove',
    GROUP_KICK_VOTE: 'group:kick:vote',
    GROUP_MESSAGE_SEND: 'group:message:send',
    MESSAGE_PIN: 'message:pin',
    MESSAGE_STAR: 'message:star',
    STARRED_LIST: 'starred:list',
    DISAPPEARING_SET: 'disappearing:set',
    NOTIF_PREFS_SET: 'notif:prefs:set',
    NOTIF_PREFS_GET: 'notif:prefs:get',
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
    GROUP_TOPOLOGY: 'group:topology',
    GROUP_PERSISTENT_SET: 'group:persistent:set',
    GROUP_HISTORY: 'group:history',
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
    E2EE_PUBLIC_KEY: 'e2ee:public_key',
    E2EE_MLKEM_CT: 'e2ee:mlkem_ct',
    CALL_OFFER: 'call:offer',
    CALL_ANSWER: 'call:answer',
    CALL_ICE: 'call:ice',
    CALL_END: 'call:end',
    CALL_REJECT: 'call:reject',
    DELIVERY_FAILED: 'delivery_failed',
    MESSAGE_REJECTED: 'message_rejected',
    TYPING_CHANGED: 'typing:changed',
    RECEIPT_READ: 'receipt:read',
    MESSAGE_REACTED: 'message:reacted',
    MESSAGE_EDITED: 'message:edited',
    MESSAGE_DELETED: 'message:deleted',
    POLL_VOTED: 'poll:voted',
    POLL_CLOSED: 'poll:closed',
    PROFILE_UPDATED: 'profile:updated',
    ACTIVE_USERS: 'active_users',
    ACTIVE_GROUPS: 'active_groups',
    ERROR: 'error',
    REGISTER_SUCCESS: 'register_success',
    REGISTER_ERROR: 'register_error',
    LOGIN_SUCCESS: 'login_success',
    LOGIN_ERROR: 'login_error',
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
    MESSAGE_PINNED: 'message:pinned',
    PRESENCE_UPDATE: 'presence:update',
    STARRED_RESULT: 'starred:result',
    DISAPPEARING_CHANGED: 'disappearing:changed',
    NOTIF_PREFS_RESULT: 'notif:prefs:result',
    NOTICE: 'notice',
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

// ── Socket.io event type maps ─────────────────────────────────────────

export type ServerToClientEvents = {
  readonly [EVENTS.SERVER.USER_JOINED]: (user: UserInfo) => void;
  readonly [EVENTS.SERVER.USER_LEFT]: (payload: UserLeftPayload) => void;
  readonly [EVENTS.SERVER.PRIVATE_MESSAGE]: (message: PrivateMessage) => void;
  readonly [EVENTS.SERVER.E2EE_PUBLIC_KEY]: (relay: E2eePublicKeyRelay) => void;
  readonly [EVENTS.SERVER.E2EE_MLKEM_CT]: (relay: MlkemCiphertextRelay) => void;
  readonly [EVENTS.SERVER.CALL_OFFER]: (relay: CallOfferRelay) => void;
  readonly [EVENTS.SERVER.CALL_ANSWER]: (relay: CallAnswerRelay) => void;
  readonly [EVENTS.SERVER.CALL_ICE]: (relay: CallIceRelay) => void;
  readonly [EVENTS.SERVER.CALL_END]: (relay: CallEndRelay) => void;
  readonly [EVENTS.SERVER.CALL_REJECT]: (relay: CallRejectRelay) => void;
  readonly [EVENTS.SERVER.DELIVERY_FAILED]: (result: DeliveryFailedPayload) => void;
  readonly [EVENTS.SERVER.MESSAGE_REJECTED]: (payload: MessageRejectedPayload) => void;
  readonly [EVENTS.SERVER.ACTIVE_USERS]: (users: readonly UserInfo[]) => void;
  readonly [EVENTS.SERVER.ACTIVE_GROUPS]: (groups: readonly GroupInfo[]) => void;
  readonly [EVENTS.SERVER.ERROR]: (payload: ErrorPayload) => void;
  readonly [EVENTS.SERVER.REGISTER_SUCCESS]: (
    result: Extract<RegisterResult, { readonly kind: 'register_success' }>,
  ) => void;
  readonly [EVENTS.SERVER.REGISTER_ERROR]: (
    result: Extract<RegisterResult, { readonly kind: 'register_error' }>,
  ) => void;
  readonly [EVENTS.SERVER.LOGIN_SUCCESS]: (
    result: Extract<LoginResult, { readonly kind: 'login_success' }>,
  ) => void;
  readonly [EVENTS.SERVER.LOGIN_ERROR]: (
    result: Extract<LoginResult, { readonly kind: 'login_error' }>,
  ) => void;
  readonly [EVENTS.SERVER.GROUP_CREATED]: (group: GroupInfo) => void;
  readonly [EVENTS.SERVER.GROUP_CREATED_ERROR]: (payload: GroupErrorPayload) => void;
  readonly [EVENTS.SERVER.GROUP_UPDATED]: (payload: GroupUpdatedPayload) => void;
  readonly [EVENTS.SERVER.GROUP_SELFDESTRUCT_CHANGED]: (
    payload: GroupSelfDestructChangedPayload,
  ) => void;
  readonly [EVENTS.SERVER.GROUP_DELETED]: (payload: GroupDeletedPayload) => void;
  readonly [EVENTS.SERVER.GROUP_INVITE_CREATED]: (payload: GroupInviteCreatedPayload) => void;
  readonly [EVENTS.SERVER.GROUP_INVITE_LIST_RESULT]: (
    payload: GroupInviteListResultPayload,
  ) => void;
  readonly [EVENTS.SERVER.GROUP_JOIN_RESULT]: (payload: GroupJoinResultPayload) => void;
  readonly [EVENTS.SERVER.GROUP_JOIN_ERROR]: (payload: GroupJoinErrorPayload) => void;
  readonly [EVENTS.SERVER.GROUP_JOIN_REQUESTED]: (payload: GroupJoinRequestedPayload) => void;
  readonly [EVENTS.SERVER.GROUP_JOIN_REQUESTS_RESULT]: (
    payload: GroupJoinRequestsResultPayload,
  ) => void;
  readonly [EVENTS.SERVER.GROUP_JOIN_DECIDED]: (payload: GroupJoinDecidedPayload) => void;
  readonly [EVENTS.SERVER.REPORT_ACKED]: (payload: ReportAckedPayload) => void;
  readonly [EVENTS.SERVER.GROUP_HISTORY_RESULT]: (payload: GroupHistoryResultPayload) => void;
  readonly [EVENTS.SERVER.GROUP_MESSAGE]: (message: GroupMessage) => void;
  readonly [EVENTS.SERVER.GROUP_MESSAGE_DELIVERY_FAILED]: (payload: GroupErrorPayload) => void;
  readonly [EVENTS.SERVER.USERS_DIRECTORY]: (usernames: readonly string[]) => void;
  readonly [EVENTS.SERVER.GROUP_MEMBER_REMOVED]: (payload: GroupMemberRemovedPayload) => void;
  readonly [EVENTS.SERVER.GROUP_KICK_TALLY]: (payload: KickTallyPayload) => void;
  readonly [EVENTS.SERVER.MEDIA_TOKEN]: (payload: MediaTokenPayload) => void;
  readonly [EVENTS.SERVER.TYPING_CHANGED]: (payload: TypingChangedPayload) => void;
  readonly [EVENTS.SERVER.RECEIPT_READ]: (payload: ReceiptReadRelay) => void;
  readonly [EVENTS.SERVER.MESSAGE_REACTED]: (payload: MessageReactedPayload) => void;
  readonly [EVENTS.SERVER.MESSAGE_EDITED]: (payload: MessageEditedPayload) => void;
  readonly [EVENTS.SERVER.MESSAGE_DELETED]: (payload: MessageDeletedPayload) => void;
  readonly [EVENTS.SERVER.POLL_VOTED]: (payload: PollVotedPayload) => void;
  readonly [EVENTS.SERVER.POLL_CLOSED]: (payload: PollClosedPayload) => void;
  readonly [EVENTS.SERVER.PROFILE_UPDATED]: (payload: ProfileUpdatedPayload) => void;
  readonly [EVENTS.SERVER.MESSAGE_PINNED]: (payload: MessagePinnedPayload) => void;
  readonly [EVENTS.SERVER.PRESENCE_UPDATE]: (payload: PresenceUpdatePayload) => void;
  readonly [EVENTS.SERVER.STARRED_RESULT]: (payload: StarredResultPayload) => void;
  readonly [EVENTS.SERVER.DISAPPEARING_CHANGED]: (payload: DisappearingChangedPayload) => void;
  readonly [EVENTS.SERVER.NOTIF_PREFS_RESULT]: (payload: NotifPrefsResultPayload) => void;
  readonly [EVENTS.SERVER.NOTICE]: (payload: NoticePayload) => void;
  readonly [EVENTS.SERVER.GROUP_CALL_ROSTER]: (payload: GroupCallRosterPayload) => void;
  readonly [EVENTS.SERVER.GROUP_CALL_JOINED]: (payload: GroupCallJoinedPayload) => void;
  readonly [EVENTS.SERVER.GROUP_CALL_LEFT]: (payload: GroupCallLeftPayload) => void;
  readonly [EVENTS.SERVER.GROUP_CALL_OFFER]: (payload: GroupCallOfferRelay) => void;
  readonly [EVENTS.SERVER.GROUP_CALL_ANSWER]: (payload: GroupCallAnswerRelay) => void;
  readonly [EVENTS.SERVER.GROUP_CALL_ICE]: (payload: GroupCallIceRelay) => void;
  readonly [EVENTS.SERVER.GROUP_CALL_SFU_CREDENTIALS]: (payload: SfuCredentialsPayload) => void;
  readonly [EVENTS.SERVER.CALL_CHAT]: (relay: CallChatRelay) => void;
  readonly [EVENTS.SERVER.GROUP_CALL_CHAT]: (relay: GroupCallChatRelay) => void;
  readonly [EVENTS.SERVER.CALL_HAND]: (relay: CallHandRelay) => void;
  readonly [EVENTS.SERVER.GROUP_CALL_HAND]: (relay: GroupCallHandRelay) => void;
  readonly [EVENTS.SERVER.GROUP_CALL_KEY]: (relay: GroupCallKeyRelay) => void;
  readonly [EVENTS.SERVER.GROUP_CALL_HAND_STATE]: (payload: GroupCallHandStatePayload) => void;
  readonly [EVENTS.SERVER.DEVICE_LIST_RESULT]: (payload: DeviceListResultPayload) => void;
  readonly [EVENTS.SERVER.DEVICE_REVOKED]: (payload: DeviceRevokedPayload) => void;
  readonly [EVENTS.SERVER.DEVICE_PAIR_CREATED]: (payload: DevicePairCreatedPayload) => void;
  readonly [EVENTS.SERVER.DEVICE_PAIR_ACCEPTED]: (payload: DevicePairAcceptedPayload) => void;
  readonly [EVENTS.SERVER.DEVICE_PAIR_REQUEST]: (payload: DevicePairRequestPayload) => void;
  readonly [EVENTS.SERVER.DEVICE_PAIR_APPROVED]: (payload: DevicePairApprovedPayload) => void;
  readonly [EVENTS.SERVER.DEVICE_PAIR_DENIED]: (payload: DevicePairDeniedPayload) => void;
  readonly [EVENTS.SERVER.DEVICE_PAIR_STATUS_RESULT]: (
    payload: DevicePairStatusResultPayload,
  ) => void;
  readonly [EVENTS.SERVER.DEVICE_LOGIN_SUCCESS]: (payload: DeviceLoginSuccessPayload) => void;
  readonly [EVENTS.SERVER.DEVICE_LOGIN_ERROR]: (payload: DeviceLoginErrorPayload) => void;
  readonly [EVENTS.SERVER.PUSH_RESULT]: (payload: PushResultPayload) => void;
};

export type ClientToServerEvents = {
  readonly [EVENTS.CLIENT.USER_JOIN]: (payload: UserJoinPayload) => void;
  readonly [EVENTS.CLIENT.MESSAGE_SEND]: (payload: EncryptedMessagePayload) => void;
  readonly [EVENTS.CLIENT.E2EE_PUBLIC_KEY]: (payload: E2eePublicKeyPayload) => void;
  readonly [EVENTS.CLIENT.E2EE_MLKEM_CT]: (payload: MlkemCiphertextPayload) => void;
  readonly [EVENTS.CLIENT.CALL_OFFER]: (payload: CallOfferPayload) => void;
  readonly [EVENTS.CLIENT.CALL_ANSWER]: (payload: CallAnswerPayload) => void;
  readonly [EVENTS.CLIENT.CALL_ICE]: (payload: CallIcePayload) => void;
  readonly [EVENTS.CLIENT.CALL_END]: (payload: CallEndPayload) => void;
  readonly [EVENTS.CLIENT.CALL_REJECT]: (payload: CallRejectPayload) => void;
  readonly [EVENTS.CLIENT.USER_REGISTER]: (payload: RegisterPayload) => void;
  readonly [EVENTS.CLIENT.USER_LOGIN]: (payload: LoginPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_CREATE]: (payload: {
    readonly name: string;
    readonly members: readonly string[];
    readonly description?: string;
  }) => void;
  readonly [EVENTS.CLIENT.GROUP_UPDATE]: (payload: GroupUpdatePayload) => void;
  readonly [EVENTS.CLIENT.GROUP_SELFDESTRUCT_SET]: (payload: GroupSelfDestructSetPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_MESSAGE_SEND]: (payload: GroupEncryptedPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_MEMBER_ADD]: (payload: GroupTargetPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_MEMBER_REMOVE]: (payload: GroupTargetPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_KICK_VOTE]: (payload: GroupTargetPayload) => void;
  readonly [EVENTS.CLIENT.TYPING_SEND]: (payload: TypingSendPayload) => void;
  readonly [EVENTS.CLIENT.RECEIPT_READ]: (payload: ReceiptReadPayload) => void;
  readonly [EVENTS.CLIENT.MESSAGE_REACT]: (payload: MessageReactPayload) => void;
  readonly [EVENTS.CLIENT.MESSAGE_EDIT]: (payload: MessageEditPayload) => void;
  readonly [EVENTS.CLIENT.MESSAGE_DELETE]: (payload: MessageDeletePayload) => void;
  readonly [EVENTS.CLIENT.POLL_VOTE]: (payload: PollVotePayload) => void;
  readonly [EVENTS.CLIENT.POLL_CLOSE]: (payload: PollClosePayload) => void;
  readonly [EVENTS.CLIENT.PROFILE_UPDATE]: (payload: ProfileUpdatePayload) => void;
  readonly [EVENTS.CLIENT.MESSAGE_PIN]: (payload: MessagePinPayload) => void;
  readonly [EVENTS.CLIENT.MESSAGE_STAR]: (payload: MessageStarPayload) => void;
  readonly [EVENTS.CLIENT.STARRED_LIST]: (payload: StarredListPayload) => void;
  readonly [EVENTS.CLIENT.DISAPPEARING_SET]: (payload: DisappearingSetPayload) => void;
  readonly [EVENTS.CLIENT.NOTIF_PREFS_SET]: (payload: NotifPrefsSetPayload) => void;
  readonly [EVENTS.CLIENT.NOTIF_PREFS_GET]: (payload: { readonly conversationKey: string }) => void;
  readonly [EVENTS.CLIENT.GROUP_MEMBER_PROMOTE]: (payload: GroupTargetPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_MEMBER_DEMOTE]: (payload: GroupTargetPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_MEMBER_ROLE]: (payload: GroupRoleSetPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_ANNOUNCE_SET]: (payload: GroupAnnounceSetPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_INVITE_CREATE]: (payload: GroupInviteCreatePayload) => void;
  readonly [EVENTS.CLIENT.GROUP_INVITE_LIST]: (payload: GroupInviteListPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_INVITE_REVOKE]: (payload: GroupInviteRevokePayload) => void;
  readonly [EVENTS.CLIENT.GROUP_JOIN]: (payload: GroupJoinPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_JOIN_REQUESTS]: (payload: GroupJoinRequestsPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_JOIN_DECIDE]: (payload: GroupJoinDecidePayload) => void;
  readonly [EVENTS.CLIENT.REPORT_SEND]: (payload: ReportSendPayload) => void;
  readonly [EVENTS.CLIENT.MESSAGE_REDACT]: (payload: MessageDeletePayload) => void;
  readonly [EVENTS.CLIENT.GROUP_KICK_RESET]: (payload: GroupTargetPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_TOPOLOGY]: (payload: GroupTopologyPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_PERSISTENT_SET]: (payload: GroupPersistentPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_HISTORY]: (payload: GroupHistoryPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_PERSISTENT_SET]: (payload: GroupPersistentPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_CALL_JOIN]: (payload: GroupCallJoinPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_CALL_LEAVE]: (payload: GroupCallLeavePayload) => void;
  readonly [EVENTS.CLIENT.GROUP_CALL_OFFER]: (payload: GroupCallOfferPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_CALL_ANSWER]: (payload: GroupCallAnswerPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_CALL_ICE]: (payload: GroupCallIcePayload) => void;
  readonly [EVENTS.CLIENT.GROUP_CALL_SFU_TOKEN]: (payload: GroupCallSfuTokenPayload) => void;
  readonly [EVENTS.CLIENT.CALL_CHAT]: (payload: CallChatPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_CALL_CHAT]: (payload: GroupCallChatPayload) => void;
  readonly [EVENTS.CLIENT.CALL_HAND]: (payload: CallHandPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_CALL_HAND]: (payload: GroupCallHandPayload) => void;
  readonly [EVENTS.CLIENT.GROUP_CALL_KEY]: (payload: GroupCallKeyPayload) => void;
  readonly [EVENTS.CLIENT.DEVICE_LIST]: () => void;
  readonly [EVENTS.CLIENT.DEVICE_REVOKE]: (payload: DeviceRevokePayload) => void;
  readonly [EVENTS.CLIENT.DEVICE_PAIR_CREATE]: (payload: DevicePairCreatePayload) => void;
  readonly [EVENTS.CLIENT.DEVICE_PAIR_ACCEPT]: (payload: DevicePairAcceptPayload) => void;
  readonly [EVENTS.CLIENT.DEVICE_PAIR_APPROVE]: (payload: DevicePairApprovePayload) => void;
  readonly [EVENTS.CLIENT.DEVICE_PAIR_DENY]: (payload: DevicePairDenyPayload) => void;
  readonly [EVENTS.CLIENT.DEVICE_PAIR_STATUS]: (payload: DevicePairStatusPayload) => void;
  readonly [EVENTS.CLIENT.DEVICE_LOGIN]: (payload: DeviceLoginPayload) => void;
  readonly [EVENTS.CLIENT.PUSH_REGISTER]: (payload: PushRegisterPayload) => void;
  readonly [EVENTS.CLIENT.PUSH_SET]: (payload: PushSetPayload) => void;
  readonly [EVENTS.CLIENT.AUTH_LOGOUT]: (payload: AuthLogoutPayload) => void;
};

// ── Utility ───────────────────────────────────────────────────────────

export function assertNever(x: never): never {
  throw new Error(`Unexpected value: ${String(x)}`);
}
