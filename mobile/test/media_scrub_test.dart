// Unit tests for the item-11.2 metadata scrubbers (pure Dart): ISO-BMFF
// udta/meta dropping, EBML Tags/Attachments/Info stripping, MP3 ID3 tags
// and the fail-closed contract — a malformed container must return null so
// the caller rejects the file instead of sending it unscrubbed.

import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/crypto/media_scrub.dart';

// ── Fixture builders ───────────────────────────────────────────────────────

Uint8List _box(String type, List<int> body) {
  final size = 8 + body.length;
  return Uint8List.fromList(<int>[
    (size >> 24) & 0xFF,
    (size >> 16) & 0xFF,
    (size >> 8) & 0xFF,
    size & 0xFF,
    ...type.codeUnits,
    ...body,
  ]);
}

List<int> _concat(List<List<int>> parts) =>
    <int>[for (final part in parts) ...part];

/// `ftyp` + `moov{ udta{ meta }, free }` — the metadata lives in two
/// nested places the scrubber must reach.
Uint8List _mp4WithUdta() {
  final ftyp = _box('ftyp', <int>[...('isom'.codeUnits), 0, 0, 0, 0]);
  final meta = _box('meta', <int>[0, 0, 0, 0, ...('GPS!'.codeUnits)]);
  final udta = _box('udta', meta);
  final free = _box('free', <int>[1, 2, 3, 4]);
  final moov = _box('moov', <int>[...udta, ...free]);
  return Uint8List.fromList(_concat(<List<int>>[ftyp, moov]));
}

/// `moov > trak{ tkhd, meta }` — a container box recursed into.
Uint8List _mp4WithTrakMeta() {
  final ftyp = _box('ftyp', <int>[...('isom'.codeUnits), 0, 0, 0, 0]);
  final trak = _box(
    'trak',
    <int>[..._box('tkhd', <int>[0, 0, 0, 0]), ..._box('meta', <int>[0, 0, 0, 0])],
  );
  final moov = _box('moov', trak);
  return Uint8List.fromList(_concat(<List<int>>[ftyp, moov]));
}

/// One EBML element: id bytes + single-byte size vint (payload < 127) or an
/// explicit size byte (0xFF = the reserved unknown-size marker).
Uint8List _el(List<int> idBytes, List<int> payload, {int? sizeByte}) {
  return Uint8List.fromList(<int>[
    ...idBytes,
    sizeByte ?? (0x80 | payload.length),
    ...payload,
  ]);
}

/// Minimal `EBML + Segment{ Info{ Title, TimecodeScale }, Tags, Tracks }`.
Uint8List _webmWithTags({bool unknownSizeTags = false, bool clusterLast = false}) {
  final title = _el(<int>[0x7B, 0xA9], 'Secret'.codeUnits);
  final timecode = _el(<int>[0x2A, 0xD7, 0xB1], <int>[0x0F, 0x42, 0x40]);
  final info = _el(<int>[0x15, 0x49, 0xA9, 0x66], <int>[...title, ...timecode]);
  final tags = unknownSizeTags
      ? _el(<int>[0x12, 0x54, 0xC3, 0x67], <int>[], sizeByte: 0xFF)
      : _el(<int>[0x12, 0x54, 0xC3, 0x67], 'tagdata'.codeUnits);
  final tracks = _el(<int>[0x16, 0x54, 0xAE, 0x6B], 'trackdata'.codeUnits);
  final cluster = clusterLast
      ? _el(
          <int>[0x1F, 0x43, 0xB6, 0x75],
          'cluster'.codeUnits,
          sizeByte: 0xFF, // unknown size: live muxers write this
        )
      : _el(<int>[0x1F, 0x43, 0xB6, 0x75], 'cluster'.codeUnits);
  final segment = _el(
    <int>[0x18, 0x53, 0x80, 0x67],
    <int>[...info, ...tracks, ...tags, ...cluster],
  );
  final header = _el(<int>[0x1A, 0x45, 0xDF, 0xA3], <int>[]);
  return Uint8List.fromList(<int>[...header, ...segment]);
}

String _latin1(Uint8List bytes) => String.fromCharCodes(bytes);

bool _containsBytes(Uint8List haystack, List<int> needle) {
  outer:
  for (var start = 0; start + needle.length <= haystack.length; start++) {
    for (var i = 0; i < needle.length; i++) {
      if (haystack[start + i] != needle[i]) continue outer;
    }
    return true;
  }
  return false;
}

void main() {
  // ── ISO-BMFF ────────────────────────────────────────────────────────────

  test('remuxMp4 drops udta/meta anywhere in the tree, keeps the rest', () {
    final input = _mp4WithUdta();
    final output = remuxMp4(input);
    expect(output, isNotNull);
    final out = output!;
    expect(_containsBytes(out, 'ftyp'.codeUnits), isTrue);
    expect(_containsBytes(out, 'udta'.codeUnits), isFalse);
    expect(_containsBytes(out, 'meta'.codeUnits), isFalse);
    // The free box survives byte-identical.
    expect(_containsBytes(out, <int>[1, 2, 3, 4]), isTrue);
    // ftyp is untouched up front.
    expect(out.sublist(0, 16), input.sublist(0, 16));
    // Only the udta box (24 bytes: 8 header + meta) disappeared.
    expect(out.length, input.length - 24);
  });

  test('remuxMp4 recurses into trak and drops nested meta', () {
    final output = remuxMp4(_mp4WithTrakMeta());
    expect(output, isNotNull);
    expect(_containsBytes(output!, 'trak'.codeUnits), isTrue);
    expect(_containsBytes(output, 'tkhd'.codeUnits), isTrue);
    expect(_containsBytes(output, 'meta'.codeUnits), isFalse);
  });

  test('remuxMp4 fails closed on malformed input', () {
    expect(remuxMp4(Uint8List.fromList(<int>[1, 2, 3])), isNull);
    // A box whose size claims more bytes than the file holds.
    expect(
      remuxMp4(
        Uint8List.fromList(
          <int>[0, 0, 0, 32, 0x66, 0x74, 0x79, 0x70, 1, 2, 3, 4],
        ),
      ),
      isNull,
    );
    // A header shorter than 8 bytes at the tail.
    expect(
      remuxMp4(
        Uint8List.fromList(
          _concat(<List<int>>[
            _box('ftyp', <int>[...('isom'.codeUnits), 0, 0, 0, 0]),
            <int>[0, 0, 0],
          ]),
        ),
      ),
      isNull,
    );
  });

  // ── EBML ────────────────────────────────────────────────────────────────

  test('stripWebmMetadata drops Tags and Info metadata, keeps Tracks', () {
    final output = stripWebmMetadata(_webmWithTags());
    expect(output, isNotNull);
    final out = output!;
    expect(_latin1(out), contains('trackdata'));
    expect(_latin1(out), isNot(contains('tagdata')));
    expect(_latin1(out), isNot(contains('Secret')));
    // TimecodeScale (1 000 000 = 0x0F4240) survives — it is structural.
    expect(_containsBytes(out, <int>[0x0F, 0x42, 0x40]), isTrue);
    // The EBML header and Segment ids are preserved.
    expect(_containsBytes(out, <int>[0x1A, 0x45, 0xDF, 0xA3]), isTrue);
    expect(_containsBytes(out, <int>[0x18, 0x53, 0x80, 0x67]), isTrue);
  });

  test('stripWebmMetadata keeps an unknown-size trailing Cluster', () {
    final output = stripWebmMetadata(_webmWithTags(clusterLast: true));
    expect(output, isNotNull);
    expect(_latin1(output!), contains('cluster'));
    expect(_latin1(output), isNot(contains('tagdata')));
  });

  test('stripWebmMetadata fails closed on unknown-size Tags', () {
    expect(stripWebmMetadata(_webmWithTags(unknownSizeTags: true)), isNull);
  });

  test('stripWebmMetadata fails closed on malformed EBML', () {
    expect(stripWebmMetadata(Uint8List.fromList(<int>[1, 2])), isNull);
    // Not an EBML header id.
    expect(
      stripWebmMetadata(Uint8List.fromList(<int>[0x1A, 0x45, 0xDF, 0xA4, 0x80])),
      isNull,
    );
    // Truncated element size.
    expect(
      stripWebmMetadata(
        Uint8List.fromList(<int>[0x1A, 0x45, 0xDF, 0xA3, 0x85, 1]),
      ),
      isNull,
    );
  });

  // ── MP3 ─────────────────────────────────────────────────────────────────

  test('stripMp3 removes ID3v2 and ID3v1, keeps the audio', () {
    final id3v2 = <int>[
      0x49, 0x44, 0x33, 3, 0, 0, // 'ID3' v2.3, flags 0
      0, 0, 0, 10, // syncsafe size = 10
      ...List<int>.filled(10, 0xAA),
    ];
    final audio = <int>[0xFF, 0xFB, 1, 2, 3, 4];
    final id3v1 = <int>[
      0x54, 0x41, 0x47, // 'TAG'
      ...List<int>.filled(125, 0),
    ];
    final output = stripMp3(Uint8List.fromList(<int>[...id3v2, ...audio, ...id3v1]));
    expect(output, isNotNull);
    expect(output!, equals(audio));
  });

  test('stripMp3 passes tagless audio through and rejects an empty result', () {
    final audio = Uint8List.fromList(<int>[0xFF, 0xFB, 9, 8, 7]);
    expect(stripMp3(audio), equals(audio));
    // An ID3v2 tag that swallows the whole file leaves nothing to send.
    expect(
      stripMp3(
        Uint8List.fromList(
          <int>[
            0x49, 0x44, 0x33, 3, 0, 0,
            0, 0, 0, 4,
            1, 2, 3, 4,
          ],
        ),
      ),
      isNull,
    );
  });

  // ── Dispatch + reject-on-failure ────────────────────────────────────────

  test('scrubPayload dispatches by mime and fails closed for bad media', () {
    final pdf = Uint8List.fromList(<int>[0x25, 0x50, 0x44, 0x46]);
    expect(scrubPayload(pdf, 'application/pdf'), equals(pdf));

    expect(scrubPayload(_mp4WithUdta(), 'video/mp4'), isNotNull);
    expect(scrubPayload(_mp4WithUdta(), 'video/quicktime'), isNotNull);
    expect(scrubPayload(_webmWithTags(), 'video/webm'), isNotNull);
    expect(
      scrubPayload(Uint8List.fromList(<int>[1, 2, 3]), 'video/mp4'),
      isNull,
    );
    expect(
      scrubPayload(Uint8List.fromList(<int>[1, 2, 3]), 'video/webm'),
      isNull,
    );
  });
}
