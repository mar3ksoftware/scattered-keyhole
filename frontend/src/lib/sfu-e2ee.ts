// ── SFU SFrame key coordination (Item 13, decision 4) ─────────────────
// Pure logic only — no livekit-client import, so the node test bundle can
// exercise the convergence rule. The browser glue (KeyProvider + worker)
// lives in sfu-call.ts and satisfies the structural types below.
//
// Protocol: the participant with the smallest userId in the room owns key
// GENERATION (once per call, and only while it holds no key yet). Key
// material travels as a JSON envelope `{k, by}` inside pairwise-encrypted
// `group_call:key` payloads; receivers adopt an envelope only when its
// generator id is lexicographically smaller than their current one, so two
// simultaneous starters always converge on ONE key. Every membership
// change re-fans the current key out to sync late joiners. The provider
// keeps a single active key; the adoption rule is what prevents split-brain.

export const SFU_KEY_BYTES = 32;

// Structural subset of livekit's ExternalE2EEKeyProvider.
export type SfuKeySink = {
  setKey(key: string | ArrayBuffer): Promise<void>;
};

export type SfuKeyState = {
  readonly key: Uint8Array;
  readonly generator: string;
};

export type SfuKeyAction =
  | { readonly kind: 'generate'; readonly key: Uint8Array }
  | { readonly kind: 'sync' }
  | { readonly kind: 'wait' };

export function generateSfuKeyBytes(): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(SFU_KEY_BYTES));
}

// Deterministic owner: lexicographically smallest identity, null when the
// room is empty (self is always passed in by the caller).
export function pickSfuKeyOwner(identities: readonly string[]): string | null {
  let owner: string | null = null;
  for (const identity of identities) {
    if (owner === null || identity < owner) owner = identity;
  }
  return owner;
}

// What this participant should do on a (debounced) membership change:
// - owner without a key yet → generate;
// - any key holder → re-fan-out the current key (sync late joiners);
// - everyone else → wait for the owner's fan-out.
export function decideSfuKeyAction(
  selfIdentity: string,
  identities: readonly string[],
  current: SfuKeyState | null,
): SfuKeyAction {
  const owner = pickSfuKeyOwner(identities);
  if (current !== null) return { kind: 'sync' };
  if (owner === selfIdentity) return { kind: 'generate', key: generateSfuKeyBytes() };
  return { kind: 'wait' };
}

// Adopt only strictly-smaller generator ids (first key adopts immediately).
export function shouldAdoptSfuKey(current: SfuKeyState | null, incomingGenerator: string): boolean {
  if (current === null) return true;
  return incomingGenerator < current.generator;
}

// Envelope = the plaintext that rides INSIDE the pairwise ciphertexts.
export function encodeSfuKeyEnvelope(key: Uint8Array, generator: string): string {
  let binary = '';
  for (const byte of key) binary += String.fromCharCode(byte);
  return JSON.stringify({ k: btoa(binary), by: generator });
}

export function decodeSfuKeyEnvelope(text: string): SfuKeyState | null {
  try {
    const parsed = JSON.parse(text) as { k?: unknown; by?: unknown };
    if (typeof parsed.k !== 'string' || typeof parsed.by !== 'string') return null;
    const binary = atob(parsed.k);
    if (binary.length !== SFU_KEY_BYTES) return null;
    const key = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) key[i] = binary.charCodeAt(i);
    return { key, generator: parsed.by };
  } catch {
    return null;
  }
}

export type SfuE2eeWiring<T> = {
  readonly keyProvider: T;
  readonly worker: Worker;
};

// Shape handed to `new Room({ encryption: … })`. Generic over the provider
// so the real ExternalE2EEKeyProvider type flows through without this
// module importing livekit-client.
export function buildSfuE2eeOptions<T extends SfuKeySink>(
  wiring: SfuE2eeWiring<T>,
): { readonly keyProvider: T; readonly worker: Worker } {
  return { keyProvider: wiring.keyProvider, worker: wiring.worker };
}
