import { z } from 'zod';
import type { ValidationResult } from './types';
import { CONSTANTS } from './types';

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

// Sender-generated per-message id; same shape as randomUUID() output.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uuidSchema = z.string().regex(UUID_PATTERN, { message: 'must be a UUID' });

const usernameSchema = z
  .string()
  .min(CONSTANTS.MIN_USERNAME_LENGTH)
  .max(CONSTANTS.MAX_USERNAME_LENGTH)
  .regex(/^[a-zA-Z0-9_-]+$/);

const ivSchema = z.string().min(1).max(CONSTANTS.MAX_IV_LENGTH).regex(BASE64_PATTERN);

const userJoinPayloadSchema = z.strictObject({
  username: usernameSchema,
  deviceId: z.string().min(1).max(CONSTANTS.MAX_DEVICE_ID_LENGTH).optional(),
  name: z.string().min(1).max(CONSTANTS.MAX_DEVICE_NAME_LENGTH).optional(),
});

const messagePayloadSchema = z.strictObject({
  id: uuidSchema,
  to: z.string().min(1).max(CONSTANTS.MAX_USERNAME_LENGTH),
  ciphertext: z.string().min(1).max(CONSTANTS.MAX_CIPHERTEXT_LENGTH),
  iv: ivSchema,
});

const pinSchema = z
  .string()
  .regex(/^\d{4,6}$/)
  .optional();

const registerPayloadSchema = z.strictObject({
  username: usernameSchema,
  password: z.string().min(CONSTANTS.MIN_PASSWORD_LENGTH).max(CONSTANTS.MAX_PASSWORD_LENGTH),
  pin: pinSchema,
  deviceId: z.string().min(1).max(CONSTANTS.MAX_DEVICE_ID_LENGTH).optional(),
  name: z.string().min(1).max(CONSTANTS.MAX_DEVICE_NAME_LENGTH).optional(),
});

const loginPayloadSchema = z.strictObject({
  username: z.string().min(1).max(CONSTANTS.MAX_USERNAME_LENGTH),
  password: z.string().min(1).max(CONSTANTS.MAX_PASSWORD_LENGTH),
  pin: pinSchema,
  deviceId: z.string().min(1).max(CONSTANTS.MAX_DEVICE_ID_LENGTH).optional(),
  name: z.string().min(1).max(CONSTANTS.MAX_DEVICE_NAME_LENGTH).optional(),
});

const e2eePublicKeyPayloadSchema = z.strictObject({
  to: z.string().min(1).max(CONSTANTS.MAX_USERNAME_LENGTH),
  publicKey: z.string().min(1).max(CONSTANTS.MAX_PUBLIC_KEY_LENGTH),
  mlkemPublicKey: z.string().min(1).optional(),
});

const callTopologySchema = z.enum(['mesh', 'sfu']);

const groupCreatePayloadSchema = z.strictObject({
  name: z.string().min(1).max(CONSTANTS.MAX_GROUP_NAME_LENGTH),
  description: z.string().max(CONSTANTS.MAX_GROUP_DESCRIPTION_LENGTH).default(''),
  persistent: z.boolean().default(false),
  // Rooms default to peer-to-peer calls; an admin can move the room to SFU.
  topology: callTopologySchema.default('mesh'),
  members: z
    .array(z.string().min(1).max(CONSTANTS.MAX_USERNAME_LENGTH))
    .max(CONSTANTS.MAX_GROUP_MEMBERS),
});

const groupUpdatePayloadSchema = z
  .strictObject({
    groupId: z.string().min(1),
    name: z.string().min(1).max(CONSTANTS.MAX_GROUP_NAME_LENGTH).optional(),
    description: z.string().max(CONSTANTS.MAX_GROUP_DESCRIPTION_LENGTH).optional(),
  })
  .refine((payload) => payload.name !== undefined || payload.description !== undefined, {
    message: 'at least one of "name" or "description" must be set',
  });

// Item 15.2: self-destruct. Additive optional fields (0/null clear a
// rule); at least one field must be present so an empty no-op is rejected
// early, and a deadline may not sit further ahead than the horizon.
const groupSelfDestructPayloadSchema = z
  .strictObject({
    groupId: z.string().min(1),
    destroyAt: z.number().int().min(0).nullish(),
    idleDays: z.number().int().min(0).max(CONSTANTS.MAX_SELF_DESTRUCT_IDLE_DAYS).nullish(),
  })
  .refine((payload) => payload.destroyAt !== undefined || payload.idleDays !== undefined, {
    message: 'at least one of "destroyAt" or "idleDays" must be set',
  })
  .refine(
    (payload) =>
      payload.destroyAt === undefined ||
      payload.destroyAt === null ||
      payload.destroyAt === 0 ||
      payload.destroyAt <= Date.now() + CONSTANTS.SELF_DESTRUCT_HORIZON_MS,
    { message: '"destroyAt" is too far in the future' },
  );

const groupMessagePayloadSchema = z.strictObject({
  id: uuidSchema,
  groupId: z.string().min(1),
  ciphertexts: z
    .array(
      z.strictObject({
        to: z.string().min(1).max(CONSTANTS.MAX_USERNAME_LENGTH),
        ciphertext: z.string().min(1).max(CONSTANTS.MAX_CIPHERTEXT_LENGTH),
        iv: ivSchema,
      }),
    )
    .min(1)
    .max(CONSTANTS.MAX_GROUP_CIPHERTEXTS),
});

const groupTargetPayloadSchema = z.strictObject({
  groupId: z.string().min(1),
  username: usernameSchema,
});

// ── Item 12: invites, joins, roles, announce, reports ────────────────

// base64url sha256 without padding is exactly 43 chars. The plaintext join
// key never appears on the wire — clients send only this hash.
const keyHashSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/, { message: 'must be a base64url sha256 hash' });

const INVITE_MAX_MS = 30 * 24 * 60 * 60 * 1000;

const groupInviteCreatePayloadSchema = z.strictObject({
  groupId: uuidSchema,
  keyHash: keyHashSchema,
  expiresMs: z
    .number()
    .int()
    .min(0)
    .max(INVITE_MAX_MS)
    .default(7 * 24 * 60 * 60 * 1000),
  maxUses: z.number().int().min(1).max(50).default(5),
  approval: z.boolean().default(false),
});

const groupInviteListPayloadSchema = z.strictObject({
  groupId: uuidSchema,
});

const groupInviteRevokePayloadSchema = z.strictObject({
  groupId: uuidSchema,
  inviteId: uuidSchema,
});

const groupJoinPayloadSchema = z.strictObject({
  room: uuidSchema,
  keyHash: keyHashSchema,
});

const groupJoinRequestsPayloadSchema = z.strictObject({
  groupId: uuidSchema,
});

const groupJoinDecidePayloadSchema = z.strictObject({
  groupId: uuidSchema,
  username: usernameSchema,
  approve: z.boolean(),
});

const groupMemberRolePayloadSchema = z.strictObject({
  groupId: uuidSchema,
  username: usernameSchema,
  role: z.enum(['admin', 'moderator', 'member']),
});

const groupAnnounceSetPayloadSchema = z.strictObject({
  groupId: uuidSchema,
  enabled: z.boolean(),
});

const reportSendPayloadSchema = z.strictObject({
  kind: z.enum(['user', 'message']),
  target: usernameSchema,
  targetId: uuidSchema.optional(),
  reason: z.enum(['spam', 'abuse', 'other']).optional(),
});

// Conversation events address either a DM peer or a group — never both.
function exactlyOneTarget(payload: {
  readonly to?: string | undefined;
  readonly groupId?: string | undefined;
}): boolean {
  return (payload.to !== undefined) !== (payload.groupId !== undefined);
}

const conversationTargetFields = {
  to: z.string().min(1).max(CONSTANTS.MAX_USERNAME_LENGTH).optional(),
  groupId: z.string().min(1).optional(),
} as const;

const exactlyOneTargetMessage = 'exactly one of "to" or "groupId" must be set';

const typingSendPayloadSchema = z
  .strictObject({
    ...conversationTargetFields,
    active: z.boolean(),
  })
  .refine(exactlyOneTarget, { message: exactlyOneTargetMessage });

const receiptReadPayloadSchema = z
  .strictObject({
    to: z.string().min(1).max(CONSTANTS.MAX_USERNAME_LENGTH),
    upTo: z.number(),
  })
  .refine((payload) => payload.upTo <= Date.now() + CONSTANTS.RECEIPT_UP_TO_FUTURE_MS, {
    message: 'upTo is too far in the future',
  });

const emojiSchema = z
  .string()
  .min(1)
  .max(CONSTANTS.MAX_EMOJI_LENGTH)
  .refine((emoji) => !/[\s\p{Cc}]/u.test(emoji), {
    message: 'emoji must not contain whitespace or control characters',
  });

const messageReactPayloadSchema = z
  .strictObject({
    ...conversationTargetFields,
    targetId: uuidSchema,
    emoji: emojiSchema,
    active: z.boolean(),
  })
  .refine(exactlyOneTarget, { message: exactlyOneTargetMessage });

const messageEditPayloadSchema = z
  .strictObject({
    ...conversationTargetFields,
    targetId: uuidSchema,
    ciphertext: z.string().min(1).max(CONSTANTS.MAX_CIPHERTEXT_LENGTH),
    iv: z.string().min(1).max(CONSTANTS.MAX_IV_LENGTH),
  })
  .refine(exactlyOneTarget, { message: exactlyOneTargetMessage });

const messageDeletePayloadSchema = z
  .strictObject({
    ...conversationTargetFields,
    targetId: uuidSchema,
    // Item 12.2: declared authorship of the target (group scope enforces it).
    from: usernameSchema.optional(),
  })
  .refine(exactlyOneTarget, { message: exactlyOneTargetMessage });

const messagePinPayloadSchema = z
  .strictObject({
    ...conversationTargetFields,
    targetId: uuidSchema,
    pinned: z.boolean(),
  })
  .refine(exactlyOneTarget, { message: exactlyOneTargetMessage });

const messageStarPayloadSchema = z.strictObject({
  messageId: z.string().min(1),
  conversationKey: z.string().min(1),
  starred: z.boolean(),
});

const starredListPayloadSchema = z.strictObject({}).optional();

// Mirrors CONSTANTS.DISAPPEARING_PRESETS: off / 24 hours / 7 days / 30 days.
const disappearingSetPayloadSchema = z
  .strictObject({
    ...conversationTargetFields,
    seconds: z.union([z.literal(0), z.literal(86400), z.literal(604800), z.literal(2592000)]),
  })
  .refine(exactlyOneTarget, { message: exactlyOneTargetMessage });

const notifPrefsSetPayloadSchema = z.strictObject({
  conversationKey: z.string().min(1),
  muted: z.boolean(),
  mentionOnly: z.boolean(),
});

// Poll definitions live inside the ciphertext, so only the pollId (the id of
// the message carrying the poll) and the chosen option index cross the wire.
// Item 12.3: exactly one ballot shape — single option, multi-choice set,
// or ranked partial permutation (distinct indices, caps match the 10-option
// poll limit). The server validates shape only and relays blindly.
const pollVotePayloadSchema = z
  .strictObject({
    ...conversationTargetFields,
    pollId: uuidSchema,
    option: z.number().int().min(0).max(9).optional(),
    options: z.array(z.number().int().min(0).max(9)).min(1).max(10).optional(),
    order: z.array(z.number().int().min(0).max(9)).min(2).max(10).optional(),
  })
  .refine(exactlyOneTarget, { message: exactlyOneTargetMessage })
  .refine(
    (payload) =>
      Number(payload.option !== undefined) +
        Number(payload.options !== undefined) +
        Number(payload.order !== undefined) ===
      1,
    { message: 'exactly one of "option", "options", or "order" must be set' },
  )
  .refine(
    (payload) =>
      payload.options === undefined || new Set(payload.options).size === payload.options.length,
    { message: '"options" must be distinct' },
  )
  .refine(
    (payload) =>
      payload.order === undefined || new Set(payload.order).size === payload.order.length,
    { message: '"order" must be distinct' },
  );

const pollClosePayloadSchema = z
  .strictObject({
    ...conversationTargetFields,
    pollId: uuidSchema,
  })
  .refine(exactlyOneTarget, { message: exactlyOneTargetMessage });

const displayNameSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(
    z
      .string()
      .min(1, 'displayName must not be empty')
      .max(CONSTANTS.MAX_DISPLAY_NAME_LENGTH, {
        message: `displayName must be at most ${CONSTANTS.MAX_DISPLAY_NAME_LENGTH} characters`,
      })
      .refine((value) => !/\p{Cc}/u.test(value), {
        message: 'displayName must not contain control characters',
      }),
  );

const statusSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(
    z
      .string()
      .max(CONSTANTS.MAX_STATUS_LENGTH, {
        message: `status must be at most ${CONSTANTS.MAX_STATUS_LENGTH} characters`,
      })
      .refine((value) => !/\p{Cc}/u.test(value), {
        message: 'status must not contain control characters',
      }),
  );

const profileUpdatePayloadSchema = z.strictObject({
  displayName: displayNameSchema,
  status: statusSchema,
});

function toValidationResult<T>(schema: z.ZodType<T>, input: unknown): ValidationResult<T> {
  const result = schema.safeParse(input);
  if (result.success) {
    return { success: true, data: result.data };
  }
  return { success: false, errors: result.error.issues.map((i) => i.message) };
}

export function validateUsername(input: unknown): ValidationResult<string> {
  return toValidationResult(usernameSchema, input);
}

// Both send events require a sender-generated UUIDv4 up front, before the
// event's own validation runs.
export function validateMessageId(input: unknown): ValidationResult<string> {
  return toValidationResult(uuidSchema, input);
}

export function validateUserJoinPayload(input: unknown): ValidationResult<{
  readonly username: string;
  readonly deviceId?: string | undefined;
  readonly name?: string | undefined;
}> {
  return toValidationResult(userJoinPayloadSchema, input);
}

export function validateMessagePayload(input: unknown): ValidationResult<{
  readonly id: string;
  readonly to: string;
  readonly ciphertext: string;
  readonly iv: string;
}> {
  return toValidationResult(messagePayloadSchema, input);
}

export function validateRegisterPayload(
  input: unknown,
): ValidationResult<z.infer<typeof registerPayloadSchema>> {
  return toValidationResult(registerPayloadSchema, input);
}

export function validateLoginPayload(
  input: unknown,
): ValidationResult<z.infer<typeof loginPayloadSchema>> {
  return toValidationResult(loginPayloadSchema, input);
}

export function validateE2eePublicKeyPayload(input: unknown): ValidationResult<{
  readonly to: string;
  readonly publicKey: string;
  readonly mlkemPublicKey?: string | undefined;
}> {
  return toValidationResult(e2eePublicKeyPayloadSchema, input);
}

export function validateGroupCreatePayload(input: unknown): ValidationResult<{
  readonly name: string;
  readonly description: string;
  readonly persistent: boolean;
  readonly topology: 'mesh' | 'sfu';
  readonly members: readonly string[];
}> {
  return toValidationResult(groupCreatePayloadSchema, input);
}

export function validateGroupUpdatePayload(
  input: unknown,
): ValidationResult<z.infer<typeof groupUpdatePayloadSchema>> {
  return toValidationResult(groupUpdatePayloadSchema, input);
}

export function validateGroupSelfDestructPayload(
  input: unknown,
): ValidationResult<z.infer<typeof groupSelfDestructPayloadSchema>> {
  return toValidationResult(groupSelfDestructPayloadSchema, input);
}

export function validateGroupMessagePayload(input: unknown): ValidationResult<{
  readonly id: string;
  readonly groupId: string;
  readonly ciphertexts: readonly {
    readonly to: string;
    readonly ciphertext: string;
    readonly iv: string;
  }[];
}> {
  return toValidationResult(groupMessagePayloadSchema, input);
}

export function validateGroupTargetPayload(
  input: unknown,
): ValidationResult<{ readonly groupId: string; readonly username: string }> {
  return toValidationResult(groupTargetPayloadSchema, input);
}

export function validateTypingSendPayload(
  input: unknown,
): ValidationResult<z.infer<typeof typingSendPayloadSchema>> {
  return toValidationResult(typingSendPayloadSchema, input);
}

export function validateReceiptReadPayload(
  input: unknown,
): ValidationResult<{ readonly to: string; readonly upTo: number }> {
  return toValidationResult(receiptReadPayloadSchema, input);
}

export function validateMessageReactPayload(
  input: unknown,
): ValidationResult<z.infer<typeof messageReactPayloadSchema>> {
  return toValidationResult(messageReactPayloadSchema, input);
}

export function validateMessageEditPayload(
  input: unknown,
): ValidationResult<z.infer<typeof messageEditPayloadSchema>> {
  return toValidationResult(messageEditPayloadSchema, input);
}

export function validateMessageDeletePayload(
  input: unknown,
): ValidationResult<z.infer<typeof messageDeletePayloadSchema>> {
  return toValidationResult(messageDeletePayloadSchema, input);
}

export function validateMessagePinPayload(
  input: unknown,
): ValidationResult<z.infer<typeof messagePinPayloadSchema>> {
  return toValidationResult(messagePinPayloadSchema, input);
}

export function validateMessageStarPayload(
  input: unknown,
): ValidationResult<z.infer<typeof messageStarPayloadSchema>> {
  return toValidationResult(messageStarPayloadSchema, input);
}

export function validateStarredListPayload(
  input: unknown,
): ValidationResult<z.infer<typeof starredListPayloadSchema>> {
  return toValidationResult(starredListPayloadSchema ?? z.strictObject({}), input ?? {});
}

export function validateNotifPrefsSetPayload(
  input: unknown,
): ValidationResult<z.infer<typeof notifPrefsSetPayloadSchema>> {
  return toValidationResult(notifPrefsSetPayloadSchema, input);
}

export function validateDisappearingSetPayload(
  input: unknown,
): ValidationResult<z.infer<typeof disappearingSetPayloadSchema>> {
  return toValidationResult(disappearingSetPayloadSchema, input);
}

export function validatePollVotePayload(
  input: unknown,
): ValidationResult<z.infer<typeof pollVotePayloadSchema>> {
  return toValidationResult(pollVotePayloadSchema, input);
}

export function validatePollClosePayload(
  input: unknown,
): ValidationResult<z.infer<typeof pollClosePayloadSchema>> {
  return toValidationResult(pollClosePayloadSchema, input);
}

export function validateProfileUpdatePayload(
  input: unknown,
): ValidationResult<{ readonly displayName: string; readonly status: string }> {
  return toValidationResult(profileUpdatePayloadSchema, input);
}

export function validateGroupMemberPromotePayload(
  input: unknown,
): ValidationResult<{ readonly groupId: string; readonly username: string }> {
  return validateGroupTargetPayload(input);
}

export function validateGroupMemberDemotePayload(
  input: unknown,
): ValidationResult<{ readonly groupId: string; readonly username: string }> {
  return validateGroupTargetPayload(input);
}

export function validateGroupInviteCreatePayload(
  input: unknown,
): ValidationResult<z.infer<typeof groupInviteCreatePayloadSchema>> {
  return toValidationResult(groupInviteCreatePayloadSchema, input);
}

export function validateGroupInviteListPayload(
  input: unknown,
): ValidationResult<{ readonly groupId: string }> {
  return toValidationResult(groupInviteListPayloadSchema, input);
}

export function validateGroupInviteRevokePayload(
  input: unknown,
): ValidationResult<{ readonly groupId: string; readonly inviteId: string }> {
  return toValidationResult(groupInviteRevokePayloadSchema, input);
}

export function validateGroupJoinPayload(
  input: unknown,
): ValidationResult<{ readonly room: string; readonly keyHash: string }> {
  return toValidationResult(groupJoinPayloadSchema, input);
}

export function validateGroupJoinRequestsPayload(
  input: unknown,
): ValidationResult<{ readonly groupId: string }> {
  return toValidationResult(groupJoinRequestsPayloadSchema, input);
}

export function validateGroupJoinDecidePayload(input: unknown): ValidationResult<{
  readonly groupId: string;
  readonly username: string;
  readonly approve: boolean;
}> {
  return toValidationResult(groupJoinDecidePayloadSchema, input);
}

export function validateGroupMemberRolePayload(input: unknown): ValidationResult<{
  readonly groupId: string;
  readonly username: string;
  readonly role: 'admin' | 'moderator' | 'member';
}> {
  return toValidationResult(groupMemberRolePayloadSchema, input);
}

export function validateGroupAnnounceSetPayload(
  input: unknown,
): ValidationResult<{ readonly groupId: string; readonly enabled: boolean }> {
  return toValidationResult(groupAnnounceSetPayloadSchema, input);
}

export function validateReportSendPayload(
  input: unknown,
): ValidationResult<z.infer<typeof reportSendPayloadSchema>> {
  return toValidationResult(reportSendPayloadSchema, input);
}

export function validateMessageRedactPayload(
  input: unknown,
): ValidationResult<z.infer<typeof messageDeletePayloadSchema>> {
  return validateMessageDeletePayload(input);
}

export function validateGroupKickResetPayload(
  input: unknown,
): ValidationResult<{ readonly groupId: string; readonly username: string }> {
  return validateGroupTargetPayload(input);
}

// ── Tier-8 call signaling validators ──
const callTargetSchema = z.strictObject({
  to: z.string().min(1).max(CONSTANTS.MAX_USERNAME_LENGTH),
});

export function validateCallOfferPayload(
  input: unknown,
): ValidationResult<{ readonly to: string; readonly sdp: string }> {
  const schema = z.strictObject({
    to: z.string().min(1).max(CONSTANTS.MAX_USERNAME_LENGTH),
    sdp: z.string().min(1),
  });
  return toValidationResult(schema, input);
}
export function validateCallAnswerPayload(
  input: unknown,
): ValidationResult<{ readonly to: string; readonly sdp: string }> {
  const schema = z.strictObject({
    to: z.string().min(1).max(CONSTANTS.MAX_USERNAME_LENGTH),
    sdp: z.string().min(1),
  });
  return toValidationResult(schema, input);
}
export function validateCallIcePayload(
  input: unknown,
): ValidationResult<{ readonly to: string; readonly candidate: string }> {
  const schema = z.strictObject({
    to: z.string().min(1).max(CONSTANTS.MAX_USERNAME_LENGTH),
    candidate: z.string().min(1),
  });
  return toValidationResult(schema, input);
}
export function validateCallEndPayload(input: unknown): ValidationResult<{ readonly to: string }> {
  return toValidationResult(callTargetSchema, input);
}
export function validateCallRejectPayload(
  input: unknown,
): ValidationResult<{ readonly to: string }> {
  return toValidationResult(callTargetSchema, input);
}

export function validateMlkemCiphertextPayload(
  input: unknown,
): ValidationResult<{ readonly to: string; readonly ciphertext: string }> {
  const schema = z.strictObject({
    to: z.string().min(1).max(CONSTANTS.MAX_USERNAME_LENGTH),
    ciphertext: z.string().min(1),
  });
  return toValidationResult(schema, input);
}

// ── Group call validators ──
const groupCallTargetSchema = z.strictObject({
  groupId: z.string().min(1),
  to: z.string().min(1).max(CONSTANTS.MAX_USERNAME_LENGTH),
});

const groupCallGroupSchema = z.strictObject({ groupId: z.string().min(1) });

export function validateGroupTopologyPayload(input: unknown): ValidationResult<{
  readonly groupId: string;
  readonly topology: 'mesh' | 'sfu';
}> {
  const schema = z.strictObject({
    groupId: z.string().min(1),
    topology: callTopologySchema,
  });
  return toValidationResult(schema, input);
}

export function validateGroupPersistentPayload(input: unknown): ValidationResult<{
  readonly groupId: string;
  readonly persistent: boolean;
}> {
  const schema = z.strictObject({
    groupId: z.string().min(1),
    persistent: z.boolean(),
  });
  return toValidationResult(schema, input);
}

const groupHistoryPayloadSchema = z.strictObject({
  groupId: z.string().min(1),
  since: z.number().optional(),
});

export function validateGroupHistoryPayload(
  input: unknown,
): ValidationResult<z.infer<typeof groupHistoryPayloadSchema>> {
  return toValidationResult(groupHistoryPayloadSchema, input);
}

export function validateGroupCallJoinPayload(
  input: unknown,
): ValidationResult<{ readonly groupId: string }> {
  return toValidationResult(groupCallGroupSchema, input);
}

export function validateGroupCallLeavePayload(
  input: unknown,
): ValidationResult<{ readonly groupId: string }> {
  return toValidationResult(groupCallGroupSchema, input);
}

export function validateGroupCallSfuTokenPayload(
  input: unknown,
): ValidationResult<{ readonly groupId: string }> {
  return toValidationResult(groupCallGroupSchema, input);
}

export function validateGroupCallOfferPayload(input: unknown): ValidationResult<{
  readonly groupId: string;
  readonly to: string;
  readonly sdp: string;
}> {
  const schema = groupCallTargetSchema.extend({ sdp: z.string().min(1) });
  return toValidationResult(schema, input);
}

export function validateGroupCallAnswerPayload(input: unknown): ValidationResult<{
  readonly groupId: string;
  readonly to: string;
  readonly sdp: string;
}> {
  const schema = groupCallTargetSchema.extend({ sdp: z.string().min(1) });
  return toValidationResult(schema, input);
}

export function validateGroupCallIcePayload(input: unknown): ValidationResult<{
  readonly groupId: string;
  readonly to: string;
  readonly candidate: string;
}> {
  const schema = groupCallTargetSchema.extend({ candidate: z.string().min(1) });
  return toValidationResult(schema, input);
}

// ── Item 13: in-call chat, raise-hand, SFU key validators ──
// Call chat never carries plaintext: only the pairwise ciphertext shape the
// message path already uses, so the server stays ciphertext-only.
const callCiphertextSchema = z.strictObject({
  to: z.string().min(1).max(CONSTANTS.MAX_USERNAME_LENGTH),
  ciphertext: z.string().min(1).max(CONSTANTS.MAX_CIPHERTEXT_LENGTH),
  iv: ivSchema,
});

const groupCiphertextsSchema = z
  .array(
    z.strictObject({
      to: z.string().min(1).max(CONSTANTS.MAX_USERNAME_LENGTH),
      ciphertext: z.string().min(1).max(CONSTANTS.MAX_CIPHERTEXT_LENGTH),
      iv: ivSchema,
    }),
  )
  .min(1)
  .max(CONSTANTS.MAX_GROUP_CIPHERTEXTS);

export function validateCallChatPayload(input: unknown): ValidationResult<{
  readonly to: string;
  readonly ciphertext: string;
  readonly iv: string;
}> {
  return toValidationResult(callCiphertextSchema, input);
}

export function validateGroupCallChatPayload(input: unknown): ValidationResult<{
  readonly groupId: string;
  readonly ciphertexts: readonly {
    readonly to: string;
    readonly ciphertext: string;
    readonly iv: string;
  }[];
}> {
  const schema = z.strictObject({
    groupId: z.string().min(1),
    ciphertexts: groupCiphertextsSchema,
  });
  return toValidationResult(schema, input);
}

export function validateCallHandPayload(
  input: unknown,
): ValidationResult<{ readonly to: string; readonly raised: boolean }> {
  const schema = callTargetSchema.extend({ raised: z.boolean() });
  return toValidationResult(schema, input);
}

export function validateGroupCallHandPayload(
  input: unknown,
): ValidationResult<{ readonly groupId: string; readonly raised: boolean }> {
  const schema = z.strictObject({ groupId: z.string().min(1), raised: z.boolean() });
  return toValidationResult(schema, input);
}

export function validateGroupCallKeyPayload(input: unknown): ValidationResult<{
  readonly groupId: string;
  readonly ciphertexts: readonly {
    readonly to: string;
    readonly ciphertext: string;
    readonly iv: string;
  }[];
}> {
  const schema = z.strictObject({
    groupId: z.string().min(1),
    ciphertexts: groupCiphertextsSchema,
  });
  return toValidationResult(schema, input);
}

// ── Item 14: devices, pairing, push validators ─────────────────────────

const deviceIdSchema = z.string().min(1).max(CONSTANTS.MAX_DEVICE_ID_LENGTH);
const deviceNameSchema = z.string().min(1).max(CONSTANTS.MAX_DEVICE_NAME_LENGTH);
// Raw P-256 points / public keys travel base64 (standard charset — these
// come from Web Crypto raw export and dart's base64, both standard).
const pubKeySchema = z.string().min(1).max(512).regex(BASE64_PATTERN);
// ECDSA P-256 raw r||s: 64 bytes → base64url (JSON-safe, no padding).
const sigSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9_-]+$/);
const pairingIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);
const pairingCodeSchema = z
  .string()
  .min(CONSTANTS.PAIRING_CODE_LENGTH)
  .max(CONSTANTS.PAIRING_CODE_LENGTH)
  .regex(/^[A-Za-z0-9]+$/);

export function validateDeviceRevokePayload(
  input: unknown,
): ValidationResult<{ readonly deviceId: string }> {
  return toValidationResult(z.strictObject({ deviceId: deviceIdSchema }), input);
}

export function validateDevicePairCreatePayload(input: unknown): ValidationResult<{
  readonly name: string;
  readonly signPub: string;
}> {
  return toValidationResult(
    z.strictObject({ name: deviceNameSchema, signPub: pubKeySchema }),
    input,
  );
}

export function validateDevicePairAcceptPayload(input: unknown): ValidationResult<{
  readonly code: string;
  readonly name: string;
  readonly encPub: string;
  readonly sigPub: string;
}> {
  const schema = z.strictObject({
    code: pairingCodeSchema,
    name: deviceNameSchema,
    encPub: pubKeySchema,
    sigPub: pubKeySchema,
  });
  return toValidationResult(schema, input);
}

export function validateDevicePairApprovePayload(input: unknown): ValidationResult<{
  readonly pairingId: string;
  readonly cert: string;
  readonly sig: string;
  readonly ciphertext: string;
  readonly iv: string;
}> {
  const schema = z.strictObject({
    pairingId: pairingIdSchema,
    // The exact signed string — length-bounded JSON, never parsed before
    // the signature verifies.
    cert: z.string().min(2).max(4096),
    sig: sigSchema,
    ciphertext: z.string().min(1).max(CONSTANTS.MAX_PAIR_KEY_BLOB_BYTES),
    iv: ivSchema,
  });
  return toValidationResult(schema, input);
}

export function validatePairingIdPayload(
  input: unknown,
): ValidationResult<{ readonly pairingId: string }> {
  return toValidationResult(z.strictObject({ pairingId: pairingIdSchema }), input);
}

export function validateDeviceLoginPayload(input: unknown): ValidationResult<{
  readonly deviceId: string;
  readonly ts: number;
  readonly sig: string;
}> {
  const schema = z.strictObject({
    deviceId: deviceIdSchema,
    ts: z.number().int().min(0),
    sig: sigSchema,
  });
  return toValidationResult(schema, input);
}

export function validatePushRegisterPayload(input: unknown): ValidationResult<{
  readonly token: string;
  readonly platform: 'fcm' | 'apns';
}> {
  const schema = z.strictObject({
    token: z.string().min(1).max(CONSTANTS.MAX_PUSH_TOKEN_LENGTH),
    platform: z.enum(['fcm', 'apns']),
  });
  return toValidationResult(schema, input);
}

export function validatePushSetPayload(
  input: unknown,
): ValidationResult<{ readonly enabled: boolean }> {
  return toValidationResult(z.strictObject({ enabled: z.boolean() }), input);
}

export function validateAuthLogoutPayload(input: unknown): ValidationResult<Record<string, never>> {
  // Fire-and-forget with an empty strict body: any field is a client bug.
  return toValidationResult(z.strictObject({}), input ?? {});
}
