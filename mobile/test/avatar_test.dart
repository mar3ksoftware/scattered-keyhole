// Item 10.1 (pure): avatar envelope strictness, local mapping store
// semantics (last-wins, bound, persistence), the dart:ui pipeline
// (center-crop 256px re-encode = metadata scrub) and blob crypto.

import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/crypto/media_crypto.dart';
import 'package:scattered_keyhole/src/state/avatar_store.dart';
import 'package:scattered_keyhole/src/utils/avatar.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Minimal 1×1 red PNG (68 bytes) — a valid decode target for dart:ui.
const String kOnePixelPngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8'
    'z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

Uint8List onePixelPng() => base64Decode(kOnePixelPngBase64);

AvatarEntry entry({
  required String f,
  required int ts,
  String k = 'QUJD',
  String i = 'REVG',
  String s = 'U0hB',
}) =>
    AvatarEntry(f: f, k: k, i: i, s: s, ts: ts);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('avatar envelope', () {
    test('wrap → parse roundtrip keeps every field', () {
      final original = entry(f: 'file-9', ts: 1700000000123);
      final parsed = parseAvatarEnvelope(wrapAvatarEnvelope(original));
      expect(parsed, isNotNull);
      expect(parsed!.f, 'file-9');
      expect(parsed.k, original.k);
      expect(parsed.i, original.i);
      expect(parsed.s, original.s);
      expect(parsed.ts, original.ts);
      expect(parsed.isClear, isFalse);
    });

    test('clear wraps as f:"" only and parses to isClear', () {
      final wire = wrapAvatarEnvelope(entry(f: '', ts: 42));
      final decoded = jsonDecode(wrapAvatarEnvelope(entry(f: '', ts: 42)))
          as Map<String, dynamic>;
      expect((decoded['b'] as Map<String, dynamic>).keys, ['f', 'ts']);
      final parsed = parseAvatarEnvelope(wire);
      expect(parsed, isNotNull);
      expect(parsed!.isClear, isTrue);
      expect(parsed.ts, 42);
    });

    test('malformed envelopes never produce a mapping', () {
      const bad = <String>[
        'not json',
        '{"t":"text","b":"hi"}',
        '{"t":"avatar"}',
        '{"t":"avatar","b":"nope"}',
        '{"t":"avatar","b":{"f":"x"}}', // ts missing
        '{"t":"avatar","b":{"f":"x","ts":0}}', // ts not positive
        '{"t":"avatar","b":{"f":"x","ts":"nope"}}',
        '{"t":"avatar","b":{"f":"x","ts":1,"k":"!!"}}', // not base64
        '{"t":"avatar","b":{"f":"x","ts":1,"k":"QUJD","i":"!"}}',
        '{"t":"avatar","b":{"f":"x","ts":1,"k":"QUJD","i":"REVG"}}', // s missing
        '{"t":"avatar","b":{"f":1,"ts":1}}', // f not a string
        '',
      ];
      for (final plaintext in bad) {
        expect(
          parseAvatarEnvelope(plaintext),
          isNull,
          reason: 'must reject: $plaintext',
        );
      }
    });

    test('double ts survives as int (json may decode it as double)', () {
      final parsed = parseAvatarEnvelope(
        '{"t":"avatar","b":{"f":"x","ts":1700000000123.0,'
        '"k":"QUJD","i":"REVG","s":"U0hB"}}',
      );
      expect(parsed, isNotNull);
      expect(parsed!.ts, 1700000000123);
    });
  });

  group('AvatarStore', () {
    late AvatarStore store;

    setUp(() async {
      SharedPreferences.setMockInitialValues(<String, Object>{});
      store = AvatarStore();
      await store.load();
    });

    test('last-wins by ts: an older announcement never replaces', () {
      expect(store.put('alice', entry(f: 'new', ts: 200)), isTrue);
      expect(store.put('alice', entry(f: 'old', ts: 100)), isFalse);
      expect(store.get('alice')!.f, 'new');
      // Equal ts overwrites (same instant, idempotent re-announce).
      expect(store.put('alice', entry(f: 'same', ts: 200)), isTrue);
      expect(store.get('alice')!.f, 'same');
    });

    test('clear drops the mapping and wins only against older ts', () {
      store.put('alice', entry(f: 'pic', ts: 100));
      expect(store.put('alice', entry(f: '', ts: 50)), isFalse);
      expect(store.get('alice'), isNotNull);
      expect(store.put('alice', entry(f: '', ts: 150)), isTrue);
      expect(store.get('alice'), isNull);
    });

    test('mapping is bounded to 100 entries (oldest ts evicted)', () {
      for (var i = 0; i < 101; i++) {
        store.put('user-$i', entry(f: 'f-$i', ts: i + 1));
      }
      expect(store.get('user-0'), isNull); // ts 1 evicted
      expect(store.get('user-1'), isNotNull);
      expect(store.get('user-100'), isNotNull);
    });

    test('persists to SharedPreferences and reloads', () async {
      store.put('alice', entry(f: 'pic', ts: 100));
      store.put('bob', entry(f: '', ts: 200)); // clear never persists as entry
      await Future<void>.delayed(Duration.zero);

      final reloaded = AvatarStore();
      await reloaded.load();
      expect(reloaded.get('alice')!.f, 'pic');
      expect(reloaded.get('bob'), isNull);
    });

    test('corrupt persisted payload loads as an empty store', () async {
      SharedPreferences.setMockInitialValues(<String, Object>{
        kAvatarKeysPref: '{not json',
      });
      final reloaded = AvatarStore();
      await reloaded.load();
      expect(reloaded.get('alice'), isNull);
    });

    test('attempt window: one fetch per fileId per 10s, failures never retry',
        () {
      expect(store.shouldAttempt('f-1', 1000), isTrue);
      expect(store.shouldAttempt('f-1', 5000), isFalse);
      expect(store.shouldAttempt('f-1', 12000), isTrue);
      store.markFailed('f-1');
      expect(store.shouldAttempt('f-1', 99000), isFalse);
      expect(store.isFailed('f-1'), isTrue);
    });

    test('clear() wipes mapping, images and the persisted key', () async {
      store.put('alice', entry(f: 'pic', ts: 100));
      store.putImage('pic', Uint8List.fromList(const [1, 2, 3]));
      await Future<void>.delayed(Duration.zero);
      store.clear();
      expect(store.get('alice'), isNull);
      expect(store.image('pic'), isNull);
      final raw = SharedPreferences.getInstance();
      expect((await raw).getString(kAvatarKeysPref), isNull);
    });
  });

  group('prepareAvatar pipeline', () {
    test('fail closed: empty, garbage and oversized input return null', () async {
      expect(await prepareAvatar(Uint8List(0)), isNull);
      expect(
        await prepareAvatar(Uint8List.fromList(const [0, 1, 2, 3, 4])),
        isNull,
      );
      expect(await prepareAvatar(Uint8List(16 * 1024 * 1024 + 1)), isNull);
    });

    test('center-crops to a 256×256 PNG under the 128 KiB cap', () async {
      final output = await prepareAvatar(onePixelPng());
      expect(output, isNotNull);
      expect(output!.length, lessThanOrEqualTo(128 * 1024));
      // PNG signature.
      expect(
        output.sublist(0, 8),
        const [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A],
      );
      // IHDR width/height at fixed offsets 16..24.
      final width = ByteData.sublistView(output, 16, 20).getUint32(0);
      final height = ByteData.sublistView(output, 20, 24).getUint32(0);
      expect(width, 256);
      expect(height, 256);
    });

    test('re-encode drops metadata chunks riding the input (EXIF scrub)',
        () async {
      // Splice a tEXt chunk (stand-in for EXIF/XMP payloads) into the PNG.
      final withMeta = _insertChunk(onePixelPng(), 'tEXt',
          Uint8List.fromList(utf8.encode('Comment\u0000EXIF-MARKER-PAYLOAD')));
      expect(_containsAscii(withMeta, 'EXIF-MARKER-PAYLOAD'), isTrue);

      final output = await prepareAvatar(withMeta);
      expect(output, isNotNull);
      // Fresh encoder bytes: our payload and any tEXt chunk are gone.
      expect(_containsAscii(output!, 'EXIF-MARKER-PAYLOAD'), isFalse);
      expect(_hasChunkType(output, 'tEXt'), isFalse);
      expect(_hasChunkType(output, 'eXIf'), isFalse);
    });
  });

  group('blob crypto', () {
    test('encryptAvatar roundtrip: sha over ciphertext, decrypt recovers',
        () {
      final plain = Uint8List.fromList(const [9, 8, 7, 6]);
      final sealed = encryptAvatar(plain);
      expect(base64Decode(sealed.key), hasLength(32));
      expect(base64Decode(sealed.iv), hasLength(12));
      expect(sealed.sha256, sha256Base64(sealed.ciphertext));
      final opened = decryptBytes(
        sealed.ciphertext,
        base64Decode(sealed.key),
        base64Decode(sealed.iv),
      );
      expect(opened, plain);
    });

    test('tampered ciphertext fails authentication', () {
      final sealed = encryptAvatar(Uint8List.fromList(const [1, 2, 3]));
      final tampered = Uint8List.fromList(sealed.ciphertext);
      tampered[0] ^= 0xFF;
      expect(
        () => decryptBytes(
          tampered,
          base64Decode(sealed.key),
          base64Decode(sealed.iv),
        ),
        throwsA(anything),
      );
    });
  });
}

// ── PNG chunk helpers (spec-level test tooling) ───────────────────────────

Uint8List _insertChunk(Uint8List png, String type, Uint8List data) {
  // PNG = signature(8) + chunks… + IEND(12 bytes: len4+type4+crc4).
  final iend = png.length - 12;
  final head = png.sublist(0, iend);
  final tail = png.sublist(iend);
  final typeBytes = ascii.encode(type);
  final body = Uint8List.fromList(<int>[
    ..._be32(data.length),
    ...typeBytes,
    ...data,
    ..._be32(_crc32(<int>[...typeBytes, ...data])),
  ]);
  return Uint8List.fromList(<int>[...head, ...body, ...tail]);
}

bool _hasChunkType(Uint8List png, String type) {
  final typeBytes = ascii.encode(type);
  var offset = 8; // skip the signature
  while (offset + 8 <= png.length) {
    final length = ByteData.sublistView(png, offset, offset + 4).getUint32(0);
    if (png[offset + 4] == typeBytes[0] &&
        png[offset + 5] == typeBytes[1] &&
        png[offset + 6] == typeBytes[2] &&
        png[offset + 7] == typeBytes[3]) {
      return true;
    }
    offset += 12 + length; // len + type + data + crc
  }
  return false;
}

bool _containsAscii(Uint8List haystack, String needle) {
  final bytes = ascii.encode(needle);
  outer:
  for (var i = 0; i + bytes.length <= haystack.length; i++) {
    for (var j = 0; j < bytes.length; j++) {
      if (haystack[i + j] != bytes[j]) continue outer;
    }
    return true;
  }
  return false;
}

List<int> _be32(int value) => <int>[
  (value >> 24) & 0xFF,
  (value >> 16) & 0xFF,
  (value >> 8) & 0xFF,
  value & 0xFF,
];

int _crc32(List<int> data) {
  var crc = 0xFFFFFFFF;
  for (final byte in data) {
    crc ^= byte;
    for (var bit = 0; bit < 8; bit++) {
      crc = (crc & 1) != 0 ? (crc >> 1) ^ 0xEDB88320 : crc >> 1;
    }
  }
  return (crc ^ 0xFFFFFFFF) & 0xFFFFFFFF;
}
