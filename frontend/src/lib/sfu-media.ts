// ── SFU media gate (Item 13) ───────────────────────────────────────────
// Pure intent bookkeeping, no livekit-client import — the browser glue in
// sfu-call.ts applies the effects.
//
// LiveKit's SFrame cryptor DROPS incoming frames that arrive before the
// room has a key (and logs a MissingKey console error), and encoding
// outbound frames without one fails the same way. So media flows in BOTH
// directions only after the first key lands: the room joins with
// `autoSubscribe: false`, outbound publish waits, and everything the UI
// asked for is replayed in one batch when `setKey` succeeds.

export type SfuMediaKind = 'mic' | 'camera' | 'screen';

export type SfuMediaGate = {
  readonly keyReady: boolean;
  readonly wants: Readonly<Record<SfuMediaKind, boolean>>;
};

export type SfuMediaEffect =
  | { readonly kind: 'subscribe-all' }
  | {
      readonly kind: 'publish-mic' | 'publish-camera' | 'publish-screen';
      readonly enabled: boolean;
    };

export type SfuMediaGateResult = {
  readonly gate: SfuMediaGate;
  readonly effects: readonly SfuMediaEffect[];
};

const publishKind: Record<SfuMediaKind, 'publish-mic' | 'publish-camera' | 'publish-screen'> = {
  mic: 'publish-mic',
  camera: 'publish-camera',
  screen: 'publish-screen',
};

// Mic and camera start ON (matching the old eager publish); screen share
// stays off until the user asks for it.
export function createSfuMediaGate(): SfuMediaGate {
  return { keyReady: false, wants: { mic: true, camera: true, screen: false } };
}

// First key lands: replay every pending want and open the inbound side.
// Later keys (a stricter generator wins mid-call) change nothing here —
// the provider swap itself is all they need.
export function sfuMediaKeyReady(gate: SfuMediaGate): SfuMediaGateResult {
  if (gate.keyReady) return { gate, effects: [] };
  return {
    gate: { keyReady: true, wants: gate.wants },
    effects: [
      { kind: 'publish-mic', enabled: gate.wants.mic },
      { kind: 'publish-camera', enabled: gate.wants.camera },
      { kind: 'publish-screen', enabled: gate.wants.screen },
      { kind: 'subscribe-all' },
    ],
  };
}

// A control toggled: remember the intent, push it live only once media
// flows. Toggling to the current value is a no-op.
export function sfuMediaWant(
  gate: SfuMediaGate,
  kind: SfuMediaKind,
  enabled: boolean,
): SfuMediaGateResult {
  if (gate.wants[kind] === enabled) return { gate, effects: [] };
  const next: SfuMediaGate = {
    keyReady: gate.keyReady,
    wants: { ...gate.wants, [kind]: enabled },
  };
  return {
    gate: next,
    effects: gate.keyReady ? [{ kind: publishKind[kind], enabled }] : [],
  };
}
