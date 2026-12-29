// ── Item 14: device pairing controller (web) ───────────────────────────
// Framework-free state machine behind the Settings → Devices UI. Speaks to
// the server through an injected emit function and receives server events
// through handle* methods (ChatContext wires the socket; tests use a fake).
//
// Primary role: startLink → created (code/QR) → request → approve (signed
// cert + sealed key sync) / deny.
// Secondary role: enterCode → accepted → status polling → approved → open
// key sync, import the identity, persist the linked record, device:login.

import type {
  DeviceDto,
  DeviceListResultPayload,
  DeviceLoginErrorPayload,
  DeviceLoginPayload,
  DeviceLoginSuccessPayload,
  DevicePairAcceptedPayload,
  DevicePairApprovedPayload,
  DevicePairCreatedPayload,
  DevicePairDeniedPayload,
  DevicePairRequestPayload,
  DevicePairStatusResultPayload,
  DeviceRevokedPayload,
} from '../types';
import { CONSTANTS } from '../types';
import {
  clearLinkedDevice,
  type LinkedDeviceRecord,
  linkedDeviceId,
  loadLinkedDevice,
  loginMessage,
  saveLinkedDevice,
} from './device-id';
import { type KeySyncExport, openKeySync, sealKeySync } from './key-sync';

export type DevicesView = {
  readonly devices: readonly DeviceDto[];
  // Primary role: an open pairing session waiting for (or holding) a request.
  readonly pairing: {
    readonly pairingId: string;
    readonly code: string;
    readonly expiresAt: number;
    // Name of the secondary device once it accepted the code.
    readonly deviceName: string | null;
  } | null;
  // Secondary role: progress of "enter pairing code".
  readonly linking: {
    readonly phase: 'waiting' | 'linked' | 'denied' | 'expired' | 'error';
    readonly message: string | null;
  } | null;
};

export type DevicesDeps = {
  readonly emit: (event: string, payload: Record<string, unknown>) => void;
  // JSON plaintext of the primary's full E2EE session (E2eeSession.exportState).
  readonly exportKeySync: () => Promise<string>;
  // Adopts the exported session on the secondary (E2eeSession.importState).
  readonly importKeySync: (state: KeySyncExport) => Promise<void>;
  readonly getUserId: () => string | null;
  readonly now?: () => number;
  readonly onLoginError?: (reason: DeviceLoginErrorPayload['reason']) => void;
};

export const DEVICE_LOGIN_MESSAGES: Record<DeviceLoginErrorPayload['reason'], string> = {
  unknown_device: 'This device was revoked or has expired. Link it again.',
  revoked: 'This device was revoked or has expired. Link it again.',
  expired: 'This device was revoked or has expired. Link it again.',
  bad_signature: 'This device could not be verified. Link it again.',
  stale_timestamp: 'Device clock is off. Check the system time and try again.',
  validation_failed: 'This device could not be verified. Link it again.',
  rate_limited: 'Too many attempts. Please wait a moment and try again.',
};

const EMPTY_VIEW: DevicesView = { devices: [], pairing: null, linking: null };

// Display name this browser registers on its own device row.
export const WEB_DEVICE_NAME = 'Web browser';

function bytesToB64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function b64ToUrl(b64: string): string {
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function generateEcdh(): Promise<{ pub: string; priv: CryptoKey }> {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair;
  return {
    pub: bytesToB64(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))),
    priv: kp.privateKey,
  };
}

async function generateEcdsa(): Promise<{ pub: string; priv: CryptoKey }> {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  return {
    pub: bytesToB64(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))),
    priv: kp.privateKey,
  };
}

async function signEcdsa(priv: CryptoKey, message: string): Promise<string> {
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    priv,
    new TextEncoder().encode(message),
  );
  return b64ToUrl(bytesToB64(new Uint8Array(sig)));
}

// Boot path for an already-linked browser: sign the login message with the
// persisted key and emit device:login.
export async function buildDeviceLoginPayload(
  record: LinkedDeviceRecord,
  ts: number,
): Promise<DeviceLoginPayload> {
  const priv = await crypto.subtle.importKey(
    'jwk',
    record.sigPrivJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  return {
    deviceId: record.deviceId,
    ts,
    sig: await signEcdsa(priv, loginMessage(record.deviceId, ts)),
  };
}

type PairingSession = {
  readonly pairingId: string;
  readonly signPriv: CryptoKey;
  request: DevicePairRequestPayload | null;
};

type LinkSession = {
  readonly pairingId: string;
  readonly encPriv: CryptoKey;
  readonly sigPriv: CryptoKey;
  readonly name: string;
  imported: boolean;
};

type PendingLink = {
  readonly encPriv: CryptoKey;
  readonly sigPriv: CryptoKey;
  readonly encPub: string;
  readonly sigPub: string;
  readonly deviceId: string;
  readonly name: string;
};

export class DevicesController {
  readonly #deps: DevicesDeps;
  #view: DevicesView = EMPTY_VIEW;
  #listeners = new Set<(view: DevicesView) => void>();
  #signingKey: { priv: CryptoKey; pub: string } | null = null;
  #pairing: PairingSession | null = null;
  #pendingLink: PendingLink | null = null;
  #link: LinkSession | null = null;

  constructor(deps: DevicesDeps) {
    this.#deps = deps;
  }

  readonly getView = (): DevicesView => this.#view;

  readonly subscribe = (listener: (view: DevicesView) => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #update(patch: Partial<DevicesView>): void {
    this.#view = { ...this.#view, ...patch };
    for (const listener of this.#listeners) listener(this.#view);
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now();
  }

  // ── device registry ──────────────────────────────────────────────────

  refresh(): void {
    this.#deps.emit('device:list', {});
  }

  revoke(deviceId: string): void {
    this.#deps.emit('device:revoke', { deviceId });
  }

  handleList(payload: DeviceListResultPayload): void {
    this.#update({ devices: payload.devices });
  }

  handleRevoked(payload: DeviceRevokedPayload): void {
    const linked = loadLinkedDevice();
    if (linked !== null && linked.deviceId === payload.deviceId) {
      clearLinkedDevice();
    }
    this.#update({
      devices: this.#view.devices.map((device) =>
        device.deviceId === payload.deviceId
          ? { ...device, revoked: true, connected: false }
          : device,
      ),
    });
  }

  // ── primary role: link a device ──────────────────────────────────────

  async startLink(name: string): Promise<void> {
    const keys = await generateEcdsa();
    this.#signingKey = keys;
    this.#deps.emit('device:pair:create', { name, signPub: keys.pub });
  }

  handleCreated(payload: DevicePairCreatedPayload): void {
    if (this.#signingKey === null) return;
    this.#pairing = {
      pairingId: payload.pairingId,
      signPriv: this.#signingKey.priv,
      request: null,
    };
    this.#update({
      pairing: {
        pairingId: payload.pairingId,
        code: payload.code,
        expiresAt: payload.expiresAt,
        deviceName: null,
      },
    });
  }

  handleRequest(payload: DevicePairRequestPayload): void {
    const pairing = this.#pairing;
    if (pairing === null || pairing.pairingId !== payload.pairingId) return;
    pairing.request = payload;
    if (this.#view.pairing !== null) {
      this.#update({ pairing: { ...this.#view.pairing, deviceName: payload.name } });
    }
  }

  // Signs the certificate with the per-pairing key and seals the key-sync
  // export to the secondary's encPub — all three ride one approve event.
  async approve(): Promise<void> {
    const pairing = this.#pairing;
    if (pairing === null || pairing.request === null) return;
    const request = pairing.request;
    const userId = this.#deps.getUserId();
    if (userId === null) return;
    const iat = this.#now();
    const deviceId = await linkedDeviceId(request.encPub);
    const cert = JSON.stringify({
      v: 1,
      userId,
      deviceId,
      name: request.name,
      encPub: request.encPub,
      sigPub: request.sigPub,
      iat,
      exp: iat + CONSTANTS.DEVICE_CERT_LIFETIME_MS,
    });
    const sig = await signEcdsa(pairing.signPriv, cert);
    const plaintext = await this.#deps.exportKeySync();
    const blob = await sealKeySync(plaintext, request.encPub);
    this.#deps.emit('device:pair:approve', {
      pairingId: pairing.pairingId,
      cert,
      sig,
      ciphertext: blob.ciphertext,
      iv: blob.iv,
    });
  }

  deny(): void {
    const pairing = this.#pairing;
    if (pairing === null) return;
    this.#deps.emit('device:pair:deny', { pairingId: pairing.pairingId });
  }

  handleApproved(_payload: DevicePairApprovedPayload): void {
    this.#pairing = null;
    this.#signingKey = null;
    this.#update({ pairing: null });
  }

  handleDenied(_payload: DevicePairDeniedPayload): void {
    this.#pairing = null;
    this.#signingKey = null;
    this.#update({ pairing: null });
  }

  cancelPairing(): void {
    const pairing = this.#pairing;
    if (pairing !== null) {
      this.#deps.emit('device:pair:deny', { pairingId: pairing.pairingId });
    }
    this.#pairing = null;
    this.#signingKey = null;
    this.#update({ pairing: null });
  }

  // ── secondary role: enter a pairing code ─────────────────────────────

  async enterCode(code: string, name: string): Promise<void> {
    const trimmed = code.trim();
    if (trimmed.length === 0) return;
    const enc = await generateEcdh();
    const sig = await generateEcdsa();
    const deviceId = await linkedDeviceId(enc.pub);
    this.#pendingLink = {
      encPriv: enc.priv,
      sigPriv: sig.priv,
      encPub: enc.pub,
      sigPub: sig.pub,
      deviceId,
      name,
    };
    this.#deps.emit('device:pair:accept', {
      code: trimmed,
      name,
      encPub: enc.pub,
      sigPub: sig.pub,
    });
  }

  handleAccepted(payload: DevicePairAcceptedPayload): void {
    const pending = this.#pendingLink;
    if (pending === null) return;
    this.#link = {
      pairingId: payload.pairingId,
      encPriv: pending.encPriv,
      sigPriv: pending.sigPriv,
      name: pending.name,
      imported: false,
    };
    this.#pendingLink = null;
    this.#update({ linking: { phase: 'waiting', message: null } });
  }

  // Called by the panel's backoff timer while phase === 'waiting'.
  pollStatus(): void {
    const link = this.#link;
    if (link === null || link.imported) return;
    this.#deps.emit('device:pair:status', { pairingId: link.pairingId });
  }

  async handleStatus(payload: DevicePairStatusResultPayload): Promise<void> {
    const link = this.#link;
    if (link === null) return;
    if (payload.state === 'pending') return;
    if (payload.state === 'denied') {
      this.#link = null;
      this.#update({ linking: { phase: 'denied', message: null } });
      return;
    }
    if (payload.state === 'expired') {
      this.#link = null;
      this.#update({ linking: { phase: 'expired', message: null } });
      return;
    }
    // approved — pull username + cert + sealed key sync exactly once.
    if (link.imported) return;
    if (
      payload.keyBlob === undefined ||
      payload.username === undefined ||
      payload.cert === undefined ||
      payload.deviceId === undefined
    ) {
      this.#link = null;
      this.#update({
        linking: { phase: 'error', message: 'Pairing finished without key material. Try again.' },
      });
      return;
    }
    link.imported = true;
    try {
      const json = await openKeySync(payload.keyBlob.ciphertext, payload.keyBlob.iv, link.encPriv);
      const state = JSON.parse(json) as KeySyncExport;
      if (state.v !== 1) throw new Error('unsupported key-sync version');
      await this.#deps.importKeySync(state);
      const sigPrivJwk = await crypto.subtle.exportKey('jwk', link.sigPriv);
      saveLinkedDevice({
        deviceId: payload.deviceId,
        username: payload.username,
        cert: payload.cert,
        sigPrivJwk,
      });
      const ts = this.#now();
      const sig = await signEcdsa(link.sigPriv, loginMessage(payload.deviceId, ts));
      this.#deps.emit('device:login', { deviceId: payload.deviceId, ts, sig });
    } catch {
      link.imported = false;
      this.#update({
        linking: {
          phase: 'error',
          message: 'Could not import the key material. Try pairing again.',
        },
      });
    }
  }

  handleLoginSuccess(_payload: DeviceLoginSuccessPayload): void {
    if (this.#link === null && this.#pendingLink === null) return;
    this.#link = null;
    this.#pendingLink = null;
    this.#update({ linking: { phase: 'linked', message: null } });
    this.refresh();
  }

  // A generic SERVER.ERROR while a pairing flow is live (invalid code,
  // device cap, bad approval signature, rate limit): fail the flow loudly
  // instead of letting the secondary poll until the pairing TTL expires.
  // No pairing in flight → nothing to fail, the toast alone stands.
  handleError(message: string): void {
    const wasPending = this.#pendingLink !== null || this.#link !== null;
    const wasPairing = this.#pairing !== null;
    if (!wasPending && !wasPairing) return;
    this.#pendingLink = null;
    this.#link = null;
    this.#pairing = null;
    this.#signingKey = null;
    this.#update({
      pairing: null,
      linking: { phase: 'error', message },
    });
  }

  handleLoginError(payload: DeviceLoginErrorPayload): void {
    if (
      payload.reason === 'revoked' ||
      payload.reason === 'expired' ||
      payload.reason === 'unknown_device'
    ) {
      clearLinkedDevice();
    }
    const wasLinking = this.#link !== null || this.#pendingLink !== null;
    this.#link = null;
    this.#pendingLink = null;
    if (wasLinking) {
      this.#update({
        linking: { phase: 'error', message: DEVICE_LOGIN_MESSAGES[payload.reason] },
      });
    }
    this.#deps.onLoginError?.(payload.reason);
  }

  cancelLink(): void {
    this.#link = null;
    this.#pendingLink = null;
    this.#update({ linking: null });
  }
}
