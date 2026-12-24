// ── SFU media gate (Item 13) ──────────────────────────────────────────────
//
// Pure intent bookkeeping shared by [LiveKitSfuTransport]; no LiveKit
// types, so the rules stay unit-testable.
//
// LiveKit's SFrame cryptor DROPS incoming frames that arrive before the
// room has a key (and logs a MissingKey error), and encoding outbound
// frames without one fails the same way. So media flows in BOTH
// directions only after the first key lands: the room joins with
// `autoSubscribe: false`, outbound publish waits, and everything the UI
// asked for is replayed in one batch when `setKey` succeeds.

/// Which outbound publication a control wants to drive.
enum SfuMediaKind { mic, camera, screen }

/// One deferred action for the transport to apply.
sealed class SfuMediaEffect {
  const SfuMediaEffect();
}

/// Subscribe to every remote publication (opens the inbound side).
final class SfuSubscribeAll extends SfuMediaEffect {
  const SfuSubscribeAll();
}

/// Publish or mute one outbound source.
final class SfuPublish extends SfuMediaEffect {
  const SfuPublish(this.kind, this.enabled);

  final SfuMediaKind kind;
  final bool enabled;
}

class SfuMediaGate {
  /// True once the first SFrame key has been registered with the provider.
  bool keyReady = false;

  // Mic and camera start ON (matching the old eager publish); screen
  // share stays off until the user asks for it.
  bool mic = true;
  bool camera = true;
  bool screen = false;

  /// First key: replay every pending want and open the inbound side.
  /// Later keys (a stricter generator wins mid-call) change nothing here
  /// — the provider swap itself is all they need.
  List<SfuMediaEffect> onKeyReady() {
    if (keyReady) return const <SfuMediaEffect>[];
    keyReady = true;
    return <SfuMediaEffect>[
      SfuPublish(SfuMediaKind.mic, mic),
      SfuPublish(SfuMediaKind.camera, camera),
      SfuPublish(SfuMediaKind.screen, screen),
      const SfuSubscribeAll(),
    ];
  }

  /// A control toggled: remember the intent, return the effect to apply
  /// only once media flows. Toggling to the current value is a no-op.
  List<SfuMediaEffect> want(SfuMediaKind kind, bool enabled) {
    switch (kind) {
      case SfuMediaKind.mic:
        if (mic == enabled) return const <SfuMediaEffect>[];
        mic = enabled;
      case SfuMediaKind.camera:
        if (camera == enabled) return const <SfuMediaEffect>[];
        camera = enabled;
      case SfuMediaKind.screen:
        if (screen == enabled) return const <SfuMediaEffect>[];
        screen = enabled;
    }
    if (!keyReady) return const <SfuMediaEffect>[];
    return <SfuMediaEffect>[SfuPublish(kind, enabled)];
  }
}
