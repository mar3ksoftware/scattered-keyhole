// Item 13: the SFU media gate — no media in either direction before the
// first SFrame key lands (LiveKit drops and logs keyless frames).
import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/calls/sfu_media_gate.dart';

void main() {
  group('SfuMediaGate', () {
    test('starts keyless with mic and camera wanted, screen off', () {
      final gate = SfuMediaGate();
      expect(gate.keyReady, isFalse);
      expect(gate.mic, isTrue);
      expect(gate.camera, isTrue);
      expect(gate.screen, isFalse);
    });

    test('first key replays the pending wants and opens the inbound side', () {
      final effects = SfuMediaGate().onKeyReady();
      expect(effects, hasLength(4));
      expect(
        effects[0],
        isA<SfuPublish>()
            .having((e) => e.kind, 'kind', SfuMediaKind.mic)
            .having((e) => e.enabled, 'enabled', isTrue),
      );
      expect(
        effects[1],
        isA<SfuPublish>()
            .having((e) => e.kind, 'kind', SfuMediaKind.camera)
            .having((e) => e.enabled, 'enabled', isTrue),
      );
      expect(
        effects[2],
        isA<SfuPublish>()
            .having((e) => e.kind, 'kind', SfuMediaKind.screen)
            .having((e) => e.enabled, 'enabled', isFalse),
      );
      expect(effects[3], isA<SfuSubscribeAll>());
    });

    test('a second key is a no-op — the provider swap needs no media churn', () {
      final gate = SfuMediaGate();
      gate.onKeyReady();
      expect(gate.onKeyReady(), isEmpty);
      expect(gate.keyReady, isTrue);
    });

    test('toggles before the key are deferred, then replayed on arrival', () {
      final gate = SfuMediaGate();
      expect(gate.want(SfuMediaKind.mic, false), isEmpty);
      expect(gate.want(SfuMediaKind.screen, true), isEmpty);
      expect(gate.mic, isFalse);
      expect(gate.screen, isTrue);

      final effects = gate.onKeyReady();
      expect(
        effects[0],
        isA<SfuPublish>()
            .having((e) => e.kind, 'kind', SfuMediaKind.mic)
            .having((e) => e.enabled, 'enabled', isFalse),
      );
      expect(
        effects[2],
        isA<SfuPublish>()
            .having((e) => e.kind, 'kind', SfuMediaKind.screen)
            .having((e) => e.enabled, 'enabled', isTrue),
      );
      expect(effects[3], isA<SfuSubscribeAll>());
    });

    test('toggles after the key apply immediately, one effect each', () {
      final gate = SfuMediaGate();
      gate.onKeyReady();
      final muted = gate.want(SfuMediaKind.mic, false);
      expect(muted, hasLength(1));
      expect(
        muted.single,
        isA<SfuPublish>()
            .having((e) => e.kind, 'kind', SfuMediaKind.mic)
            .having((e) => e.enabled, 'enabled', isFalse),
      );
      expect(gate.want(SfuMediaKind.mic, true), hasLength(1));
    });

    test('toggling to the current value changes nothing', () {
      final gate = SfuMediaGate();
      gate.onKeyReady();
      expect(gate.want(SfuMediaKind.camera, true), isEmpty);
      expect(gate.camera, isTrue);
    });
  });
}
