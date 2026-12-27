// Item 14: device-pairing crypto — ECDSA proofs, the deterministic
// deviceId (must match backend `src/devices.ts` byte-for-byte), the
// forward-secret key-sync channel and the identity JWK roundtrip that
// lets a linked device adopt the primary's E2EE identity.

import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/crypto/device_crypto.dart';
import 'package:scattered_keyhole/src/crypto/e2ee.dart';

void main() {
  group('ECDSA P-256 device signatures', () {
    test('sign/verify roundtrip over the login message', () {
      final key = generateDeviceSigningKey();
      final message = deviceLoginMessage('dev_abc123', 1766000000000);
      expect(message, 'sk-device-login:v1:dev_abc123:1766000000000');

      final sig = signDeviceMessage(key, message);
      expect(verifyDeviceSignature(key.publicKeyB64, message, sig), isTrue);
      // Tampered message and wrong key both fail closed.
      expect(
        verifyDeviceSignature(key.publicKeyB64, '$message!', sig),
        isFalse,
      );
      final other = generateDeviceSigningKey();
      expect(verifyDeviceSignature(other.publicKeyB64, message, sig), isFalse);
      expect(verifyDeviceSignature(key.publicKeyB64, message, 'AAAA'), isFalse);
    });

    test('scalar export/import reproduces the same public key', () {
      final key = generateDeviceSigningKey();
      final scalar = exportDeviceSigningScalar(key);
      final restored = importDeviceSigningKey(scalar);
      expect(restored.publicKeyB64, key.publicKeyB64);

      final message = deviceLoginMessage('dev_x', 42);
      expect(
        verifyDeviceSignature(
          key.publicKeyB64,
          message,
          signDeviceMessage(restored, message),
        ),
        isTrue,
      );
    });

    test('signature wire format is unpadded base64url of 64 bytes', () {
      final key = generateDeviceSigningKey();
      final sig = signDeviceMessage(key, 'hello');
      expect(sig, isNot(contains('=')));
      expect(sig, isNot(contains('+')));
      expect(sig, isNot(contains('/')));
      final raw = base64Url.normalize(sig);
      expect(base64Url.decode(raw), hasLength(64));
    });
  });

  group('linkedDeviceId', () {
    test('matches the backend formula (sha256 over the base64 STRING)', () async {
      // Vector computed with node: 'dev_' +
      // sha256('A TEST ENC PUB KEY 0123456789').digest('base64url')[0..22].
      const encPub = 'A TEST ENC PUB KEY 0123456789';
      expect(await linkedDeviceId(encPub), 'dev_RyMwmvHncgySErGhzOLNeM');
    });

    test('is deterministic and prefixed', () async {
      const encPub = 'BMxQvExamplePublicKeyBase64==';
      final first = await linkedDeviceId(encPub);
      expect(first, await linkedDeviceId(encPub));
      expect(first, startsWith('dev_'));
      expect(first.length, 4 + 22);
    });
  });

  group('key-sync channel', () {
    test('seal/open roundtrip with a 65-byte ephemeral prefix', () async {
      final recipient = await generateKeyPair();
      final recipientPub = await exportPublicKey(recipient.publicKey);
      const plaintext = '{"v":1,"identity":{},"peers":[]}';

      final blob = await sealKeySync(plaintext, recipientPub);
      final combined = base64Decode(blob['ciphertext']!);
      expect(combined.length, greaterThan(66));
      expect(combined[0], 0x04); // uncompressed P-256 point
      // IV is standard base64 of 12 bytes (same as the e2ee primitives).
      expect(base64Decode(blob['iv']!), hasLength(12));

      final opened = await openKeySync(blob['ciphertext']!, blob['iv']!, recipient);
      expect(opened, plaintext);
    });

    test('a different recipient key cannot open the blob', () async {
      final recipient = await generateKeyPair();
      final stranger = await generateKeyPair();
      final blob = await sealKeySync('secret', await exportPublicKey(recipient.publicKey));
      await expectLater(
        openKeySync(blob['ciphertext']!, blob['iv']!, stranger),
        throwsA(isA<Exception>()),
      );
    });

    test('truncated blobs are rejected', () async {
      final recipient = await generateKeyPair();
      await expectLater(
        openKeySync(base64Encode(List<int>.filled(10, 1)), 'AAAAAAAAAAA=', recipient),
        throwsA(isA<FormatException>()),
      );
    });
  });

  group('identity JWK', () {
    test('roundtrip preserves the key pair', () async {
      final keyPair = await generateKeyPair();
      final jwk = identityJwk(keyPair);
      expect(jwk['kty'], 'EC');
      expect(jwk['crv'], 'P-256');
      for (final field in ['x', 'y', 'd']) {
        final value = jwk[field] as String;
        expect(value, isNot(contains('=')));
        expect(value, isNot(contains('+')));
        expect(value, isNot(contains('/')));
      }

      final restored = await identityFromJwk(jwk);
      expect(restored.privateScalarHex, keyPair.privateScalarHex);
      expect(
        base64Encode(restored.publicKey.rawBytes),
        base64Encode(keyPair.publicKey.rawBytes),
      );
    });
  });
}
