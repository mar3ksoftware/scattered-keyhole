// Unit tests for the attachment crypto helpers: fileId generation, the
// AES-256-GCM round-trip, the frozen anti-swap hash, metadata stripping
// and descriptor envelope validation (contract A.2).

import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:pointycastle/api.dart' show InvalidCipherTextException;
import 'package:scattered_keyhole/src/crypto/media_crypto.dart';
import 'package:scattered_keyhole/src/models/models.dart';

void main() {
  test('generateMediaId returns lowercase UUID v4 ids that never repeat', () {
    final first = generateMediaId();
    final second = generateMediaId();
    expect(
      first,
      matches(
        r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
      ),
    );
    expect(first, isNot(second));
  });

  test('encryptBytes/decryptBytes round-trip; wrong key fails to authenticate', () {
    final key = randomBytes32();
    final iv = randomIv12();
    final data = Uint8List.fromList(
      List<int>.generate(200, (index) => index % 256),
    );

    final ciphertext = encryptBytes(data, key, iv);
    expect(ciphertext, isNot(orderedEquals(data)));
    expect(decryptBytes(ciphertext, key, iv), orderedEquals(data));

    expect(
      () => decryptBytes(ciphertext, randomBytes32(), iv),
      throwsA(isA<InvalidCipherTextException>()),
    );
  });

  test('sha256Base64 matches the frozen digest of "abc"', () {
    expect(
      sha256Base64(Uint8List.fromList(utf8.encode('abc'))),
      'ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=',
    );
  });

  test('chunkNonce XORs the LE32 index into the first four IV bytes (11.1)', () {
    final iv = Uint8List.fromList(List<int>.generate(12, (index) => index));
    // Chunk 0 is the plain IV — index 0 XORs to nothing.
    expect(chunkNonce(iv, 0), orderedEquals(iv));
    final one = chunkNonce(iv, 1);
    expect(one[0], iv[0] ^ 1);
    expect(one.sublist(4), iv.sublist(4));
    // Little-endian across the first four bytes for a wide index.
    final wide = chunkNonce(iv, 0x01020304);
    expect(wide[0], iv[0] ^ 0x04);
    expect(wide[1], iv[1] ^ 0x03);
    expect(wide[2], iv[2] ^ 0x02);
    expect(wide[3], iv[3] ^ 0x01);
    // The caller's IV is never mutated (it is copied first).
    expect(iv, orderedEquals(List<int>.generate(12, (index) => index)));
  });

  test('stripImageMetadata drops JPEG APP1 and PNG metadata chunks only', () {
    // JPEG: SOI + APP1(Exif) + APP2(ICC) + scan + EOI. The length fields
    // cover the 2 length bytes plus the payload, as JPEG segments require.
    const soi = <int>[0xFF, 0xD8];
    const app1 = <int>[0xFF, 0xE1, 0x00, 0x06, 0x45, 0x78, 0x69, 0x66];
    const app2 = <int>[0xFF, 0xE2, 0x00, 0x06, 0x49, 0x43, 0x43, 0x58];
    const scan = <int>[0xFF, 0xDA, 0x00, 0x04, 0x01, 0x02, 0x03, 0xAA, 0xBB];
    const eoi = <int>[0xFF, 0xD9];
    final jpeg = Uint8List.fromList([
      ...soi,
      ...app1,
      ...app2,
      ...scan,
      ...eoi,
    ]);

    final strippedJpeg = stripImageMetadata(jpeg, 'image/jpeg');
    expect(strippedJpeg, isNotNull);
    // APP1 is gone; APP2 and the entropy-coded scan stay byte-identical.
    expect(strippedJpeg, orderedEquals([...soi, ...app2, ...scan, ...eoi]));

    // PNG: signature + IHDR + eXIf + IDAT + tIME + IEND (synthetic CRCs —
    // the stripper copies kept chunks without verifying them).
    Uint8List chunk(String type, List<int> data) {
      final builder = BytesBuilder();
      final length = data.length;
      builder.add([
        (length >> 24) & 0xFF,
        (length >> 16) & 0xFF,
        (length >> 8) & 0xFF,
        length & 0xFF,
      ]);
      builder.add(type.codeUnits);
      builder.add(data);
      builder.add(const <int>[0, 0, 0, 0]);
      return builder.toBytes();
    }

    const signature = <int>[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    final ihdr = chunk('IHDR', List<int>.filled(13, 1));
    final exif = chunk('eXIf', const <int>[1, 2, 3, 4]);
    final idat = chunk('IDAT', List<int>.filled(8, 9));
    final time = chunk('tIME', List<int>.filled(7, 5));
    final iend = chunk('IEND', const <int>[]);
    final png = Uint8List.fromList([
      ...signature,
      ...ihdr,
      ...exif,
      ...idat,
      ...time,
      ...iend,
    ]);

    final strippedPng = stripImageMetadata(png, 'image/png');
    expect(strippedPng, isNotNull);
    expect(strippedPng, orderedEquals([...signature, ...ihdr, ...idat, ...iend]));

    // Garbage never survives a strip — the caller fails closed.
    expect(
      stripImageMetadata(Uint8List.fromList(const <int>[1, 2, 3, 4, 5, 6, 7, 8]), 'image/jpeg'),
      isNull,
    );
    expect(
      stripImageMetadata(Uint8List.fromList(const <int>[1, 2, 3, 4, 5, 6, 7, 8]), 'image/png'),
      isNull,
    );
    expect(
      stripImageMetadata(Uint8List.fromList([...signature, 0, 0, 0, 5]), 'image/png'),
      isNull,
    );
  });

  test('MediaDescriptor.tryParse accepts a valid envelope and rejects the rest', () {
    final key = base64Encode(randomBytes32());
    final iv = base64Encode(randomIv12());
    final sha256 = base64Encode(List<int>.filled(32, 7));
    final fileId = generateMediaId();
    final envelope = jsonEncode(<String, Object?>{
      't': 'media',
      'v': 1,
      'fileId': fileId,
      'key': key,
      'iv': iv,
      'sha256': sha256,
      'mime': 'image/jpeg',
      'size': 183422,
      'w': 1920,
      'h': 1080,
      'name': 'IMG_0042.jpg',
    });

    final descriptor = MediaDescriptor.tryParse(envelope);
    expect(descriptor, isNotNull);
    expect(descriptor!.fileId, fileId);
    expect(descriptor.key, key);
    expect(descriptor.iv, iv);
    expect(descriptor.sha256, sha256);
    expect(descriptor.mime, 'image/jpeg');
    expect(descriptor.size, 183422);
    expect(descriptor.w, 1920);
    expect(descriptor.h, 1080);
    expect(descriptor.name, 'IMG_0042.jpg');
    expect(descriptor.toJson(), jsonDecode(envelope));

    // Rejection matrix — every malformed shape falls back to plain text.
    String withField(String field, Object? value) {
      final map = Map<String, Object?>.from(descriptor.toJson());
      map[field] = value;
      return jsonEncode(map);
    }

    String withoutField(String field) {
      final map = Map<String, Object?>.from(descriptor.toJson());
      map.remove(field);
      return jsonEncode(map);
    }

    expect(MediaDescriptor.tryParse('just some plain text'), isNull);
    expect(MediaDescriptor.tryParse(withField('t', 'text')), isNull);
    expect(MediaDescriptor.tryParse(withoutField('key')), isNull);
    expect(
      MediaDescriptor.tryParse(withField('iv', base64Encode(List<int>.filled(11, 0)))),
      isNull,
    );
    expect(MediaDescriptor.tryParse(withField('size', 0)), isNull);
    expect(
      MediaDescriptor.tryParse(
        withField('fileId', '6f9619ff-8b86-4d01-c42d-00cf4fc964ff'),
      ),
      isNull,
    );
    expect(MediaDescriptor.tryParse(withoutField('h')), isNull);
  });

  test('chunked descriptors (n/cs) validate as a matched pair (11.1)', () {
    const chunk = 4 * 1024 * 1024;
    final size = chunk + 100;

    String enc({Object? n, Object? csValue, int? overrideSize}) {
      final map = <String, Object?>{
        't': 'media',
        'v': 1,
        'fileId': generateMediaId(),
        'key': base64Encode(randomBytes32()),
        'iv': base64Encode(randomIv12()),
        'sha256': base64Encode(List<int>.filled(32, 7)),
        'mime': 'application/pdf',
        'size': overrideSize ?? size,
      };
      if (n != null) map['n'] = n;
      if (csValue != null) map['cs'] = csValue;
      return jsonEncode(map);
    }

    final ok = MediaDescriptor.tryParse(enc(n: 2, csValue: chunk));
    expect(ok, isNotNull);
    expect(ok!.n, 2);
    expect(ok.cs, chunk);
    // The pair survives the JSON round trip.
    expect(MediaDescriptor.tryParse(jsonEncode(ok.toJson()))!.n, 2);

    // n == 1 with cs == 1 normalizes to an absent pair.
    final normalized = MediaDescriptor.tryParse(
      enc(n: 1, csValue: 1, overrideSize: 12),
    );
    expect(normalized, isNotNull);
    expect(normalized!.n, isNull);
    expect(normalized.cs, isNull);

    // Half a pair, a non-integer and n == 1 with a real cs all reject.
    expect(MediaDescriptor.tryParse(enc(csValue: chunk)), isNull);
    expect(MediaDescriptor.tryParse(enc(n: 2)), isNull);
    expect(MediaDescriptor.tryParse(enc(n: '2', csValue: chunk)), isNull);
    expect(
      MediaDescriptor.tryParse(enc(n: 1, csValue: chunk, overrideSize: 12)),
      isNull,
    );

    // Layout: three chunks cannot cover this size.
    expect(MediaDescriptor.tryParse(enc(n: 3, csValue: chunk)), isNull);

    // Bounds: n <= 512, cs <= 8 MiB.
    expect(MediaDescriptor.tryParse(enc(n: 513, csValue: chunk)), isNull);
    expect(
      MediaDescriptor.tryParse(
        enc(
          n: 2,
          csValue: 9 * 1024 * 1024,
          overrideSize: 9 * 1024 * 1024 + 10,
        ),
      ),
      isNull,
    );
  });

  test('size caps and the file allowlist split files from rich media (11.1)', () {
    expect(isFileMime('application/pdf'), isTrue);
    expect(isFileMime('application/zip'), isTrue);
    expect(isFileMime('image/png'), isFalse);
    expect(sizeCapForMime('application/zip'), maxFileBytes);
    expect(sizeCapForMime('video/mp4'), maxMediaBytes);

    String enc({required String mime, required int size}) => jsonEncode(
      <String, Object?>{
        't': 'media',
        'v': 1,
        'fileId': generateMediaId(),
        'key': base64Encode(randomBytes32()),
        'iv': base64Encode(randomIv12()),
        'sha256': base64Encode(List<int>.filled(32, 7)),
        'mime': mime,
        'size': size,
      },
    );

    expect(MediaDescriptor.tryParse(enc(mime: 'image/png', size: maxMediaBytes)), isNotNull);
    expect(MediaDescriptor.tryParse(enc(mime: 'image/png', size: maxMediaBytes + 1)), isNull);
    // Files ride the higher cap; rich media stays at 16 MiB.
    expect(MediaDescriptor.tryParse(enc(mime: 'application/pdf', size: 50 * 1024 * 1024)), isNotNull);
    expect(MediaDescriptor.tryParse(enc(mime: 'application/pdf', size: maxFileBytes + 1)), isNull);
  });
}
