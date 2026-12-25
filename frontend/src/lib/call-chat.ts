// ── In-call chat (Item 13) ────────────────────────────────────────────
// E2EE, relay-only, wiped when the call ends. Messages live in component
// state only — nothing here ever touches localStorage, IndexedDB or the
// server's stores. The crypto shape mirrors the DM/group message paths so
// the server sees the same opaque ciphertexts it already relays.

// Client plaintext cap (spec 13.1). The server caps ciphertext size; this
// keeps oversized pastes from being encrypted into a rejected payload.
export const CALL_CHAT_MAX_CHARS = 500;

// Bounded transcript: a long call should not grow unbounded state.
export const CALL_CHAT_MAX_MESSAGES = 200;

export type CallChatMessage = {
  readonly id: string;
  readonly fromUsername: string;
  readonly text: string;
  readonly at: number;
  readonly self: boolean;
};

// Structural subset of E2eeSession the call-chat paths need, so tests can
// supply an in-memory implementation backed by the real AES-GCM helpers.
export type CallChatCrypto = {
  hasSharedKey(peerUsername: string): boolean;
  ensureSelfKey(selfUsername: string): Promise<void>;
  encrypt(
    peerUsername: string,
    plaintext: string,
  ): Promise<{ readonly ciphertext: string; readonly iv: string }>;
  decrypt(peerUsername: string, ciphertext: string, iv: string): Promise<string>;
};

export type CallChatCipherEntry = {
  readonly to: string;
  readonly ciphertext: string;
  readonly iv: string;
};

export function clipCallChatText(text: string): string {
  return text.slice(0, CALL_CHAT_MAX_CHARS);
}

export function appendCallChat(
  messages: readonly CallChatMessage[],
  message: CallChatMessage,
): readonly CallChatMessage[] {
  const next = [...messages, message];
  if (next.length <= CALL_CHAT_MAX_MESSAGES) return next;
  return next.slice(next.length - CALL_CHAT_MAX_MESSAGES);
}

export const emptyCallChat: readonly CallChatMessage[] = [];

// 1:1: one ciphertext for the peer. Returns null when the secure session
// is not ready — the caller surfaces the frozen "Secure session not ready"
// error and nothing is emitted.
export async function encryptCallChatDm(
  crypto: CallChatCrypto,
  peerUsername: string,
  text: string,
): Promise<{ readonly ciphertext: string; readonly iv: string } | null> {
  if (!crypto.hasSharedKey(peerUsername)) return null;
  try {
    return await crypto.encrypt(peerUsername, clipCallChatText(text));
  } catch {
    return null;
  }
}

// Group: per-member fan-out over pairwise keys (the group:message:send
// pattern). The self entry is included so the sender's own echo decrypts.
export async function encryptCallChatGroup(
  crypto: CallChatCrypto,
  selfUsername: string,
  memberUsernames: readonly string[],
  text: string,
): Promise<readonly CallChatCipherEntry[] | null> {
  try {
    await crypto.ensureSelfKey(selfUsername);
  } catch {
    return null;
  }
  const plaintext = clipCallChatText(text);
  const ciphertexts: CallChatCipherEntry[] = [];
  for (const username of memberUsernames) {
    if (!crypto.hasSharedKey(username)) continue;
    try {
      const { ciphertext, iv } = await crypto.encrypt(username, plaintext);
      ciphertexts.push({ to: username, ciphertext, iv });
    } catch {
      if (username === selfUsername) return null;
    }
  }
  // The self entry proves the session works; without it the echo would be
  // undecryptable and the send is meaningless.
  if (!ciphertexts.some((entry) => entry.to === selfUsername)) return null;
  return ciphertexts;
}

// Receiver side: pull our own entry out of a relayed fan-out and decrypt
// it with the sender's shared key. Returns null when the relay did not
// address us or decryption fails (never throws — a bad frame must not
// crash the call UI).
export async function decryptCallChatEntry(
  crypto: CallChatCrypto,
  fromUsername: string,
  ciphertexts: readonly CallChatCipherEntry[],
  selfUsername: string,
): Promise<string | null> {
  const entry = ciphertexts.find((candidate) => candidate.to === selfUsername);
  if (entry === undefined) return null;
  try {
    return await crypto.decrypt(fromUsername, entry.ciphertext, entry.iv);
  } catch {
    return null;
  }
}
