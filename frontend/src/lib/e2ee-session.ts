// ── E2EE session manager ───────────────────────────────────────────────
// Manages ECDH keypair + per-peer AES-GCM shared keys.
// Adapted from backend/src/e2ee-session.ts for browser use.

import {
  deriveEcdhBits,
  deriveSharedKeyBits,
  decrypt as e2eeDecrypt,
  encrypt as e2eeEncrypt,
  exportKeyPairJwk,
  exportPublicKey,
  generateKeyPair,
  generatePqKeyPair,
  importAesKey,
  importKeyPairJwk,
  importPublicKey,
  pqDecapsulate,
  pqEncapsulate,
} from './e2ee';
import type { KeySyncExport, KeySyncPeerRecord } from './key-sync';

// ── Peer key persistence ────────────────────────────────────────────────
// Shared/hybrid AES keys are re-derived identically only while both identity
// keypairs survive; the PQ hybrid half changes every session. Queued offline
// messages (and old group history) were encrypted with the keys of the
// session that produced them, so the raw key bits are persisted per peer to
// keep decrypting after a reload. Best-effort: any failure falls back to the
// in-memory-only behaviour.

function bytesToB64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function b64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

type PersistedPeer = {
  peer: string;
  publicKey?: string;
  sharedKey?: string;
  hybridKeys?: string[];
};

const HYBRID_HISTORY_LIMIT = 6;

export class E2eeSession {
  #keyPair: CryptoKeyPair | undefined;
  #keyPairPromise: Promise<CryptoKeyPair> | undefined;
  #sharedKeys: Map<string, CryptoKey>;
  #peerPublicKeys: Map<string, string>;
  #pqKeyPair: { publicKey: Uint8Array; privateKey: Uint8Array } | undefined;
  #peerPqPublicKeys: Map<string, Uint8Array>;
  #ecdhBits: Map<string, Uint8Array>;
  #mlkemOut: Map<string, Uint8Array>;
  #mlkemIn: Map<string, Uint8Array>;
  #mlkemCtSenders: Map<string, (ct: Uint8Array) => void>;
  // Protocol v1: the hybrid key lives beside the ECDH-only key. The ECDH key
  // is never replaced — it stays available as the decrypt fallback for
  // messages sent by peers that have not completed the PQ exchange yet.
  #hybridKeys: Map<string, CryptoKey>;
  // Full persisted hybrid key list per peer: [current, ...older]. Only the
  // current one encrypts; decrypt tries every entry so ciphertexts from an
  // earlier session (queued offline messages, group history) still open.
  #hybridKeysB64: Map<string, string[]>;
  #sharedKeyB64: Map<string, string>;
  #encapPending: Set<string>;
  #pendingCts: Map<string, Uint8Array>;
  #pendingMlkemCts: Map<string, string>;
  #ownUsername: string | undefined;
  // Fires once when the persisted peer keys have been loaded (or immediately
  // when there is nothing to load). Every key read/write awaits it so a load
  // can never clobber a key derived while it was still in flight.
  #peersReady: Promise<void> | undefined;
  // Peers forgotten before the load finished: their persisted records are
  // stale (the peer may have re-keyed) and must not be rehydrated.
  #purgedDuringLoad: Set<string>;
  // Called whenever a peer's shared or hybrid key becomes usable so the
  // owner can retry messages that arrived before any key existed.
  onKeyReady: ((peerUsername: string) => void) | undefined;

  constructor() {
    this.#keyPair = undefined;
    this.#keyPairPromise = undefined;
    this.#sharedKeys = new Map();
    this.#peerPublicKeys = new Map();
    this.#pqKeyPair = undefined;
    this.#peerPqPublicKeys = new Map();
    this.#ecdhBits = new Map();
    this.#mlkemOut = new Map();
    this.#mlkemIn = new Map();
    this.#mlkemCtSenders = new Map();
    this.#hybridKeys = new Map();
    this.#hybridKeysB64 = new Map();
    this.#sharedKeyB64 = new Map();
    this.#encapPending = new Set();
    this.#pendingCts = new Map();
    this.#pendingMlkemCts = new Map();
    this.#ownUsername = undefined;
    this.#peersReady = undefined;
    this.#purgedDuringLoad = new Set();
    this.onKeyReady = undefined;
  }

  // Protocol v1: our own username decides who encapsulates. Plain string
  // comparison on both clients guarantees exactly one initiator per pair.
  setOwnUsername(username: string): void {
    if (this.#ownUsername === username) return;
    this.#ownUsername = username;
    // The initiator role may have been undecided when the parts first arrived;
    // re-run encapsulation/combination for every peer we already know.
    for (const peerUsername of this.#ecdhBits.keys()) {
      void this.#maybeEncapsulate(peerUsername).catch(() => {});
      void this.#tryCombine(peerUsername);
    }
  }

  #isInitiator(peerUsername: string): boolean {
    const own = this.#ownUsername;
    return own !== undefined && own < peerUsername;
  }

  // Serialize keypair generation: multiple public-key exchanges can start
  // concurrently, and they must all use the same keypair.
  // Version 2 adds the `peers` store; v1 databases are upgraded in place.
  async #openDb(): Promise<IDBDatabase> {
    if (typeof indexedDB === 'undefined') {
      throw new Error('indexedDB unavailable');
    }
    return new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('scattered-keyhole-e2ee', 2);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('identity')) d.createObjectStore('identity');
        if (!d.objectStoreNames.contains('peers')) d.createObjectStore('peers');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async #loadPersistedKeyPair(): Promise<CryptoKeyPair | undefined> {
    if (typeof indexedDB === 'undefined') return undefined;
    try {
      const db = await this.#openDb();
      const tx = db.transaction('identity', 'readonly');
      const store = tx.objectStore('identity');
      const record = await new Promise<unknown>((resolve, reject) => {
        const r = store.get('keypair');
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      db.close();
      if (record === undefined) return undefined;
      return importKeyPairJwk(record as { publicKey: JsonWebKey; privateKey: JsonWebKey });
    } catch {
      return undefined;
    }
  }

  async #persistKeyPair(keyPair: CryptoKeyPair): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    try {
      const exported = await exportKeyPairJwk(keyPair);
      const db = await this.#openDb();
      const tx = db.transaction('identity', 'readwrite');
      const store = tx.objectStore('identity');
      store.put(exported, 'keypair');
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Persistence is best-effort; fall back to ephemeral keys.
    }
  }

  // First key access triggers the peer-key load; later callers await the
  // same promise. Never started from the constructor — E2eeSession is
  // constructed eagerly on every render in one call site.
  async #ensurePeersLoaded(): Promise<void> {
    if (this.#peersReady === undefined) {
      this.#peersReady = this.#loadPersistedPeers();
    }
    return this.#peersReady;
  }

  async #loadPersistedPeers(): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    try {
      const db = await this.#openDb();
      const tx = db.transaction('peers', 'readonly');
      const store = tx.objectStore('peers');
      const records = await new Promise<PersistedPeer[]>((resolve, reject) => {
        const r = store.getAll();
        r.onsuccess = () => resolve((r.result ?? []) as PersistedPeer[]);
        r.onerror = () => reject(r.error);
      });
      db.close();
      for (const record of records) {
        const peer = record?.peer;
        if (typeof peer !== 'string' || peer.length === 0) continue;
        if (this.#purgedDuringLoad.has(peer)) continue;
        if (typeof record.publicKey === 'string') {
          this.#peerPublicKeys.set(peer, record.publicKey);
        }
        if (typeof record.sharedKey === 'string') {
          this.#sharedKeyB64.set(peer, record.sharedKey);
          this.#sharedKeys.set(peer, await importAesKey(b64ToBytes(record.sharedKey)));
        }
        const hybrids = Array.isArray(record.hybridKeys)
          ? record.hybridKeys.filter((k): k is string => typeof k === 'string')
          : [];
        const currentHybrid = hybrids[0];
        if (currentHybrid !== undefined) {
          this.#hybridKeysB64.set(peer, hybrids);
          this.#hybridKeys.set(peer, await importAesKey(b64ToBytes(currentHybrid)));
        }
      }
    } catch {
      // Best-effort: without persisted keys the session behaves as before.
    }
  }

  // Snapshot the current in-memory key material for one peer. Read-modify-
  // write of a single record; concurrent writers are the same tab, and the
  // callers await #ensurePeersLoaded first, so ordering is stable.
  async #savePeerRecord(peerUsername: string): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    const record: PersistedPeer = { peer: peerUsername };
    const publicKey = this.#peerPublicKeys.get(peerUsername);
    const sharedKey = this.#sharedKeyB64.get(peerUsername);
    const hybrids = this.#hybridKeysB64.get(peerUsername);
    if (publicKey !== undefined) record.publicKey = publicKey;
    if (sharedKey !== undefined) record.sharedKey = sharedKey;
    if (hybrids !== undefined && hybrids.length > 0) record.hybridKeys = hybrids;
    try {
      const db = await this.#openDb();
      const tx = db.transaction('peers', 'readwrite');
      tx.objectStore('peers').put(record, peerUsername);
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Best-effort persistence.
    }
  }

  async #deletePeerRecord(peerUsername: string): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    try {
      const db = await this.#openDb();
      const tx = db.transaction('peers', 'readwrite');
      tx.objectStore('peers').delete(peerUsername);
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Best-effort persistence.
    }
  }

  async #getKeyPair(): Promise<CryptoKeyPair> {
    if (this.#keyPair !== undefined) return this.#keyPair;
    if (this.#keyPairPromise === undefined) {
      this.#keyPairPromise = (async () => {
        const persisted = await this.#loadPersistedKeyPair();
        if (persisted !== undefined) {
          this.#keyPair = persisted;
          return persisted;
        }
        const generated = await generateKeyPair();
        this.#keyPair = generated;
        void this.#persistKeyPair(generated);
        return generated;
      })();
    }
    try {
      const keyPair = await this.#keyPairPromise;
      this.#keyPair = keyPair;
      return keyPair;
    } catch (error) {
      this.#keyPairPromise = undefined;
      throw error;
    }
  }

  async getPublicKey(): Promise<string> {
    const keyPair = await this.#getKeyPair();
    return exportPublicKey(keyPair.publicKey);
  }

  // Tier-6 PQ: ML-KEM-768 public key for hybrid key exchange.
  async getPqPublicKey(): Promise<string> {
    const pair = this.#pqKeyPair ?? (await generatePqKeyPair());
    this.#pqKeyPair = pair;
    const publicKey = btoa(String.fromCharCode(...pair.publicKey));
    // A peer may have sent their ciphertext before our keypair existed
    // (protocol v1 buffers it). Decapsulate now that we can.
    for (const [peerUsername, ciphertext] of this.#pendingMlkemCts) {
      this.#pendingMlkemCts.delete(peerUsername);
      await this.handleMlkemCiphertext(peerUsername, ciphertext);
    }
    return publicKey;
  }

  getPqPrivateKey(): Uint8Array | undefined {
    return this.#pqKeyPair?.privateKey;
  }

  // Derive a shared key with ourselves so group messages echoed back to the
  // sender (and group self-decryption) work without a network round-trip.
  async ensureSelfKey(username: string): Promise<void> {
    if (this.#sharedKeys.has(username)) return;
    const publicKey = await this.getPublicKey();
    await this.deriveSharedSecret(username, publicKey);
  }

  async deriveSharedSecret(peerUsername: string, peerPublicKeyBase64: string): Promise<CryptoKey> {
    await this.#ensurePeersLoaded();
    const keyPair = await this.#getKeyPair();
    const peerKey = await importPublicKey(peerPublicKeyBase64);
    const ecdhBits = await deriveEcdhBits(keyPair.privateKey, peerKey);
    this.#ecdhBits.set(peerUsername, new Uint8Array(ecdhBits));
    const bits = await deriveSharedKeyBits(keyPair.privateKey, peerKey);
    const sharedKey = await importAesKey(bits);
    this.#sharedKeys.set(peerUsername, sharedKey);
    this.#sharedKeyB64.set(peerUsername, bytesToB64(bits));
    this.#peerPublicKeys.set(peerUsername, peerPublicKeyBase64);
    this.#purgedDuringLoad.delete(peerUsername);
    void this.#savePeerRecord(peerUsername);
    // Encapsulate only when protocol v1 makes us the initiator for this peer
    // (or skip — handlePeerPqPublicKey does it when the PQ key arrives later).
    void this.#maybeEncapsulate(peerUsername).catch(() => {});
    void this.#tryCombine(peerUsername);
    this.onKeyReady?.(peerUsername);
    return sharedKey;
  }

  // Protocol v1: only the side with `ownUsername < peerUsername` encapsulates.
  // The reservation set keeps a concurrent ECDH/PQ arrival from sending two
  // ciphertexts (the peer would decapsulate a different secret than the one we
  // keep, silently breaking the hybrid key).
  async #maybeEncapsulate(peerUsername: string): Promise<void> {
    if (!this.#isInitiator(peerUsername)) return;
    if (this.#mlkemOut.has(peerUsername) || this.#encapPending.has(peerUsername)) return;
    const peerPqPk = this.#peerPqPublicKeys.get(peerUsername);
    if (peerPqPk === undefined) return;
    this.#encapPending.add(peerUsername);
    try {
      const { ciphertext, sharedSecret } = await pqEncapsulate(peerPqPk);
      this.#mlkemOut.set(peerUsername, sharedSecret);
      this.#sendMlkemCt(peerUsername, ciphertext);
      // ECDH bits may already be here — combine as soon as both parts exist.
      void this.#tryCombine(peerUsername);
    } finally {
      this.#encapPending.delete(peerUsername);
    }
  }

  // Send the ciphertext, buffering it when the transport callback has not
  // been registered yet (the ct handler may run before the sender wiring).
  #sendMlkemCt(peerUsername: string, ciphertext: Uint8Array): void {
    const cb = this.#mlkemCtSenders.get(peerUsername);
    if (cb !== undefined) {
      cb(ciphertext);
      return;
    }
    this.#pendingCts.set(peerUsername, ciphertext);
  }

  async encrypt(
    peerUsername: string,
    plaintext: string,
  ): Promise<{ readonly ciphertext: string; readonly iv: string }> {
    await this.#ensurePeersLoaded();
    // Protocol v1: prefer the hybrid key once both sides have combined; the
    // ECDH-only key remains the fallback for peers still on the old path.
    const key = this.#hybridKeys.get(peerUsername) ?? this.#sharedKeys.get(peerUsername);
    if (key === undefined) {
      throw new Error(`No shared key for ${peerUsername}`);
    }
    return e2eeEncrypt(plaintext, key);
  }

  async decrypt(peerUsername: string, ciphertext: string, iv: string): Promise<string> {
    await this.#ensurePeersLoaded();
    // Messages may have been encrypted before the hybrid key existed (or by
    // an old client without ML-KEM), so try the hybrid key first and fall
    // back to the ECDH-only key on authentication failure.
    const candidates: CryptoKey[] = [];
    const hybrid = this.#hybridKeys.get(peerUsername);
    if (hybrid !== undefined) candidates.push(hybrid);
    const shared = this.#sharedKeys.get(peerUsername);
    if (shared !== undefined) candidates.push(shared);
    const history = this.#hybridKeysB64.get(peerUsername) ?? [];
    if (candidates.length === 0 && history.length === 0) {
      throw new Error(`No shared key for ${peerUsername}`);
    }
    let lastError: unknown;
    for (const key of candidates) {
      try {
        return await e2eeDecrypt(ciphertext, iv, key);
      } catch (error) {
        // Wrong key for this message — try the next candidate.
        lastError = error;
      }
    }
    // Older hybrid keys (previous sessions) only matter when the current
    // material failed — import them lazily; they are rarely needed.
    for (const b64 of history) {
      try {
        return await e2eeDecrypt(ciphertext, iv, await importAesKey(b64ToBytes(b64)));
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Decryption failed');
  }

  hasSharedKey(peerUsername: string): boolean {
    return this.#sharedKeys.has(peerUsername);
  }

  // Whether the hybrid (ECDH + ML-KEM) key is available for a peer.
  hasHybridKey(peerUsername: string): boolean {
    return this.#hybridKeys.has(peerUsername);
  }

  // Safety number (Tier-6): a fingerprint of the two identity public keys so
  // users can verify the E2EE session out of band. Returns null until both
  // keys have been exchanged.
  async getSafetyNumber(peerUsername: string): Promise<string | null> {
    const peerKey = this.#peerPublicKeys.get(peerUsername);
    if (peerKey === undefined) return null;
    const ownKey = await this.getPublicKey();
    const combined = new TextEncoder().encode(`${ownKey}:${peerKey}`);
    const hash = await crypto.subtle.digest('SHA-256', combined);
    const hex = Array.from(new Uint8Array(hash))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
    return hex.match(/.{1,4}/g)?.join(' ') ?? hex;
  }

  getPeerPublicKey(peerUsername: string): string | undefined {
    return this.#peerPublicKeys.get(peerUsername);
  }

  // Register a callback for sending ML-KEM ciphertext to a peer. Any
  // ciphertext that was encapsulated before this wiring existed is flushed
  // now so it is never silently dropped.
  registerMlkemCtSender(peerUsername: string, cb: (ct: Uint8Array) => void): void {
    this.#mlkemCtSenders.set(peerUsername, cb);
    const pending = this.#pendingCts.get(peerUsername);
    if (pending !== undefined) {
      this.#pendingCts.delete(peerUsername);
      cb(pending);
    }
  }

  // Called when peer's ML-KEM public key is received. Protocol v1: only the
  // lower username encapsulates; the other side just stores the key and waits
  // for the peer's ciphertext.
  async handlePeerPqPublicKey(peerUsername: string, peerPqPkBase64: string): Promise<void> {
    const peerPqPk = Uint8Array.from(atob(peerPqPkBase64), (c) => c.charCodeAt(0));
    this.#peerPqPublicKeys.set(peerUsername, peerPqPk);
    await this.#maybeEncapsulate(peerUsername);
    await this.#tryCombine(peerUsername);
  }

  // Called when ML-KEM ciphertext is received from peer. Decapsulate and combine.
  async handleMlkemCiphertext(peerUsername: string, ciphertextBase64: string): Promise<void> {
    const sk = this.getPqPrivateKey();
    if (sk === undefined) {
      // Our keypair is generated lazily with our own public key; if the peer
      // beat us to it, buffer the ciphertext and decapsulate once we can.
      this.#pendingMlkemCts.set(peerUsername, ciphertextBase64);
      return;
    }
    const ct = Uint8Array.from(atob(ciphertextBase64), (c) => c.charCodeAt(0));
    try {
      const ss = await pqDecapsulate(sk, ct);
      this.#mlkemIn.set(peerUsername, ss);
      await this.#tryCombine(peerUsername);
    } catch {}
  }

  async #tryCombine(peerUsername: string): Promise<void> {
    await this.#ensurePeersLoaded();
    const ecdhBits = this.#ecdhBits.get(peerUsername);
    if (ecdhBits === undefined) return;
    // Protocol v1: the initiator combines with mlkemOut, the responder with
    // mlkemIn — those are the two halves of the same KEM transaction, so both
    // sides derive the same secret. (The old `mlkemIn ?? mlkemOut` pick let
    // each side choose a different secret when both had encapsulated.)
    const mlkemSs = this.#isInitiator(peerUsername)
      ? this.#mlkemOut.get(peerUsername)
      : this.#mlkemIn.get(peerUsername);
    if (mlkemSs === undefined) return;
    // HKDF(ecdh_bits || mlkem_ss) -> AES-256 key
    const combined = new Uint8Array(ecdhBits.length + mlkemSs.length);
    combined.set(ecdhBits, 0);
    combined.set(mlkemSs, ecdhBits.length);
    const keyMaterial = await crypto.subtle.importKey('raw', combined, { name: 'HKDF' }, false, [
      'deriveBits',
    ]);
    const bits = new Uint8Array(
      await crypto.subtle.deriveBits(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: new Uint8Array(0),
          info: new TextEncoder().encode('scattered-keyhole-pq-hybrid-v1'),
        },
        keyMaterial,
        256,
      ),
    );
    const aesKey = await importAesKey(bits);
    // The hybrid key is stored beside the ECDH-only key, never in place of it.
    this.#hybridKeys.set(peerUsername, aesKey);
    // Keep the key list: every KEM transaction yields a fresh secret, so the
    // previous session's key must survive for ciphertexts encrypted with it.
    const b64 = bytesToB64(bits);
    const previous = this.#hybridKeysB64.get(peerUsername) ?? [];
    if (previous[0] !== b64) {
      this.#hybridKeysB64.set(peerUsername, [b64, ...previous].slice(0, HYBRID_HISTORY_LIMIT));
      void this.#savePeerRecord(peerUsername);
    }
    this.onKeyReady?.(peerUsername);
  }

  forgetSharedKey(peerUsername: string): void {
    this.#sharedKeys.delete(peerUsername);
    this.#peerPublicKeys.delete(peerUsername);
    this.#peerPqPublicKeys.delete(peerUsername);
    this.#ecdhBits.delete(peerUsername);
    this.#mlkemOut.delete(peerUsername);
    this.#mlkemIn.delete(peerUsername);
    this.#hybridKeys.delete(peerUsername);
    this.#pendingCts.delete(peerUsername);
    this.#pendingMlkemCts.delete(peerUsername);
    this.#encapPending.delete(peerUsername);
    this.#sharedKeyB64.delete(peerUsername);
    this.#hybridKeysB64.delete(peerUsername);
    // The peer may have re-keyed: a persisted record must not resurrect the
    // stale material if the initial load is still in flight.
    this.#purgedDuringLoad.add(peerUsername);
    void this.#ensurePeersLoaded()
      .then(() => this.#deletePeerRecord(peerUsername))
      .catch(() => {});
  }

  // Public keys arrive asynchronously after a peer joins/reconnects. Wait a
  // short while for the key instead of failing the send immediately.
  async waitForSharedKey(
    peerUsername: string,
    timeoutMs = 3000,
    intervalMs = 75,
  ): Promise<boolean> {
    await this.#ensurePeersLoaded();
    if (this.hasSharedKey(peerUsername)) return true;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, intervalMs);
      });
      if (this.hasSharedKey(peerUsername)) return true;
    }
    return this.hasSharedKey(peerUsername);
  }

  // ── Item 14: key-sync export/import (linked devices) ─────────────────
  // Serializes the durable session: identity keypair (JWK), the ML-KEM
  // keypair when present, and every peer record that IndexedDB would hold.
  async exportState(): Promise<KeySyncExport> {
    await this.#ensurePeersLoaded();
    const identity = await exportKeyPairJwk(await this.#getKeyPair());
    let pq: { publicKey: string; privateKey: string } | undefined;
    if (this.#pqKeyPair !== undefined) {
      pq = {
        publicKey: bytesToB64(this.#pqKeyPair.publicKey),
        privateKey: bytesToB64(this.#pqKeyPair.privateKey),
      };
    }
    const peers: KeySyncPeerRecord[] = [];
    const names = new Set<string>([
      ...this.#peerPublicKeys.keys(),
      ...this.#sharedKeyB64.keys(),
      ...this.#hybridKeysB64.keys(),
    ]);
    for (const peer of names) {
      const record: {
        peer: string;
        publicKey?: string;
        sharedKey?: string;
        hybridKeys?: readonly string[];
      } = { peer };
      const publicKey = this.#peerPublicKeys.get(peer);
      const sharedKey = this.#sharedKeyB64.get(peer);
      const hybridKeys = this.#hybridKeysB64.get(peer);
      if (publicKey !== undefined) record.publicKey = publicKey;
      if (sharedKey !== undefined) record.sharedKey = sharedKey;
      if (hybridKeys !== undefined && hybridKeys.length > 0) record.hybridKeys = hybridKeys;
      if (
        record.publicKey !== undefined ||
        record.sharedKey !== undefined ||
        record.hybridKeys !== undefined
      ) {
        peers.push(record);
      }
    }
    return { v: 1, identity, ...(pq !== undefined ? { pq } : {}), peers };
  }

  // Adopts an exported session (linked device): identity, PQ keys, peers.
  // Existing local records are loaded first so the imported material wins,
  // then everything is written back so a reload keeps it. Persistence is
  // awaited before resolving: the caller emits device:login next, and a
  // quick tab close right after must not lose the imported key material.
  async importState(state: KeySyncExport): Promise<void> {
    if (!Array.isArray(state.peers)) {
      throw new Error('key-sync payload is missing a peers array');
    }
    const keyPair = await importKeyPairJwk(state.identity);
    await this.#ensurePeersLoaded();
    this.#keyPair = keyPair;
    this.#keyPairPromise = Promise.resolve(keyPair);
    await this.#persistKeyPair(keyPair);
    if (state.pq !== undefined) {
      this.#pqKeyPair = {
        publicKey: b64ToBytes(state.pq.publicKey),
        privateKey: b64ToBytes(state.pq.privateKey),
      };
    }
    const saves: Promise<void>[] = [];
    for (const record of state.peers) {
      if (record === null || typeof record !== 'object' || typeof record.peer !== 'string') {
        continue; // malformed peer record — skip, keys re-exchange anyway
      }
      if (record.publicKey !== undefined) {
        this.#peerPublicKeys.set(record.peer, record.publicKey);
      }
      if (record.sharedKey !== undefined) {
        this.#sharedKeyB64.set(record.peer, record.sharedKey);
        try {
          this.#sharedKeys.set(record.peer, await importAesKey(b64ToBytes(record.sharedKey)));
        } catch {
          // Malformed record — skip, the peer key can be re-exchanged.
        }
      }
      if (record.hybridKeys !== undefined && record.hybridKeys.length > 0) {
        this.#hybridKeysB64.set(record.peer, [...record.hybridKeys]);
        const currentHybrid = record.hybridKeys[0];
        if (currentHybrid !== undefined) {
          try {
            this.#hybridKeys.set(record.peer, await importAesKey(b64ToBytes(currentHybrid)));
          } catch {
            // skip
          }
        }
      }
      this.#purgedDuringLoad.delete(record.peer);
      saves.push(this.#savePeerRecord(record.peer));
    }
    await Promise.all(saves);
  }
}
