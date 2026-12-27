// ── Item 14: device-pairing crypto (ECDSA proofs + key-sync channel) ──────
//
// Byte-compatible with the web client:
//
//   * ECDSA P-256 over SHA-256, raw r||s (64 bytes) encoded base64url
//     (frontend WebCrypto P1363 format),
//   * `linkedDeviceId` = `dev_` + base64url(sha256(utf8(encPub)))[0..22]
//     (backend `src/devices.ts` mirrors this exact formula),
//   * key-sync blob = base64(65-byte raw ephemeral P-256 pub || AES-GCM ct)
//     with the existing ECDH → HKDF → AES-256-GCM primitives
//     (`frontend/src/lib/key-sync.ts`), ephemeral private key discarded
//     after sealing (forward secret pairing channel).

import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:pointycastle/api.dart'
    show PrivateKeyParameter, PublicKeyParameter;
import 'package:pointycastle/digests/sha256.dart';
import 'package:pointycastle/ecc/api.dart';
import 'package:pointycastle/ecc/curves/prime256v1.dart';
import 'package:pointycastle/macs/hmac.dart';
import 'package:pointycastle/signers/ecdsa_signer.dart';

import 'e2ee.dart';

final ECDomainParameters _p256 = ECCurve_prime256v1();

// ── base64url helpers (unpadded, JWK/wire safe) ────────────────────────────

/// Standard base64url without padding (signatures, JWK `x`/`d`).
String bytesToB64Url(List<int> bytes) =>
    base64UrlEncode(bytes).replaceAll('=', '');

/// Inverse of [bytesToB64Url]; accepts both url and standard charsets.
Uint8List b64UrlToBytes(String text) {
  var normalized = text.replaceAll('-', '+').replaceAll('_', '/');
  final pad = (4 - normalized.length % 4) % 4;
  normalized = '$normalized${'=' * pad}';
  return base64Decode(normalized);
}

// ── ECDSA P-256: the device login / cert-approval proof key ────────────────

/// A device-scoped ECDSA P-256 signing key (raw 65-byte public key on the
/// wire as standard base64).
class DeviceSigningKey {
  DeviceSigningKey._(this._privateKey, this.publicKeyB64);

  final ECPrivateKey _privateKey;

  /// Raw uncompressed point, standard base64 — travels on the wire.
  final String publicKeyB64;
}

/// Generates a fresh ECDSA P-256 key pair with the platform CSPRNG
/// (same scalar-sampling approach as `e2ee.generateKeyPair`).
DeviceSigningKey generateDeviceSigningKey() {
  BigInt d;
  do {
    final bytes = Uint8List(32);
    for (var i = 0; i < bytes.length; i++) {
      bytes[i] = _random.nextInt(256);
    }
    d = _bytesToBigInt(bytes);
  } while (d == BigInt.zero || d >= _p256.n);

  return DeviceSigningKey._(
    ECPrivateKey(d, _p256),
    base64Encode((_p256.G * d)!.getEncoded(false)),
  );
}

/// Rebuilds a signing key from its hex-encoded private scalar (the form
/// persisted in the linked-device record).
DeviceSigningKey importDeviceSigningKey(String scalarHex) {
  final d = BigInt.parse(scalarHex, radix: 16);
  final point = _p256.G * d;
  if (point == null || point.isInfinity) {
    throw StateError('Invalid P-256 scalar');
  }
  return DeviceSigningKey._(ECPrivateKey(d, _p256), base64Encode(point.getEncoded(false)));
}

/// Hex-encoded private scalar of [key] (persisted form).
String exportDeviceSigningScalar(DeviceSigningKey key) =>
    key._privateKey.d!.toRadixString(16);

/// Signs [message] (UTF-8) with ECDSA P-256 / SHA-256 and returns the raw
/// `r || s` (64 bytes) as unpadded base64url — the wire format both the
/// web client and the backend verifier expect. RFC 6979 deterministic k
/// (HMAC-backed): no SecureRandom registration needed, and signatures are
/// reproducible for the same key+message.
String signDeviceMessage(DeviceSigningKey key, String message) {
  final signer = ECDSASigner(SHA256Digest(), HMac.withDigest(SHA256Digest()))
    ..init(true, PrivateKeyParameter<ECPrivateKey>(key._privateKey));
  final signature = signer.generateSignature(
    Uint8List.fromList(utf8.encode(message)),
  ) as ECSignature;
  return bytesToB64Url(
    Uint8List.fromList([
      ..._fixedBytes(signature.r, 32),
      ..._fixedBytes(signature.s, 32),
    ]),
  );
}

/// Verifies a [signDeviceMessage] signature against a raw standard-base64
/// public key (test / local validation; the server verifies independently).
bool verifyDeviceSignature(String publicKeyB64, String message, String signatureB64Url) {
  try {
    final raw = base64Decode(publicKeyB64);
    if (raw.length != 65 || raw[0] != 0x04) return false;
    final point = _p256.curve.decodePoint(raw);
    if (point == null || point.isInfinity) return false;
    final signatureBytes = b64UrlToBytes(signatureB64Url);
    if (signatureBytes.length != 64) return false;
    final r = _bytesToBigInt(signatureBytes.sublist(0, 32));
    final s = _bytesToBigInt(signatureBytes.sublist(32));
    final verifier = ECDSASigner(SHA256Digest())
      ..init(
        false,
        PublicKeyParameter<ECPublicKey>(ECPublicKey(point, _p256)),
      );
    return verifier.verifySignature(
      Uint8List.fromList(utf8.encode(message)),
      ECSignature(r, s),
    );
  } catch (_) {
    return false;
  }
}

/// Exact string signed by `device:login` (backend + web agree on it).
String deviceLoginMessage(String deviceId, int ts) =>
    'sk-device-login:v1:$deviceId:$ts';

// ── Deterministic linked deviceId (backend formula) ────────────────────────

/// `dev_` + base64url(sha256(utf8(encPub))).substring(0, 22) — identical
/// to `linkedDeviceId` in `backend/src/devices.ts`.
Future<String> linkedDeviceId(String encPub) async {
  final digest = await _sha256(utf8.encode(encPub));
  return 'dev_${bytesToB64Url(digest).substring(0, 22)}';
}

// ── Key-sync channel (mirror of frontend/src/lib/key-sync.ts) ──────────────

/// Seals [plaintext] to the recipient's raw standard-base64 ECDH public
/// key. Returns `{ciphertext, iv}` where ciphertext = base64(65-byte
/// ephemeral pub || AES-GCM ct). The ephemeral private key never leaves
/// this function — the pairing channel is forward-secret.
Future<Map<String, String>> sealKeySync(String plaintext, String encPubB64) async {
  final ephemeral = await generateKeyPair();
  final theirPub = await importPublicKey(encPubB64);
  final bits = await deriveEcdhBits(ephemeral, theirPub);
  final key = await hkdfSha256(inputKeyMaterial: bits);
  final sealed = await encrypt(plaintext, key);
  final combined = Uint8List.fromList([
    ...ephemeral.publicKey.rawBytes,
    ...base64Decode(sealed.ciphertext),
  ]);
  return <String, String>{
    'ciphertext': base64Encode(combined),
    'iv': sealed.iv,
  };
}

/// Opens a blob sealed by the web client's `sealKeySync` (or [sealKeySync])
/// with our identity key pair.
Future<String> openKeySync(String ciphertextB64, String iv, E2eeKeyPair myKeyPair) async {
  final raw = base64Decode(ciphertextB64);
  if (raw.length < 66) {
    throw const FormatException('key-sync blob too short');
  }
  final ephPub = await importPublicKey(base64Encode(raw.sublist(0, 65)));
  final ciphertext = base64Encode(raw.sublist(65));
  final bits = await deriveEcdhBits(myKeyPair, ephPub);
  final key = await hkdfSha256(inputKeyMaterial: bits);
  return decrypt(ciphertext, iv, key);
}

// ── Identity JWK (the canonical cross-platform key-sync format) ────────────

/// Exports [keyPair] as the JWK shape the web client's WebCrypto imports
/// (`{kty, crv, x, y, d}` — base64url, unpadded).
Map<String, dynamic> identityJwk(E2eeKeyPair keyPair) {
  final raw = keyPair.publicKey.rawBytes; // 0x04 || X || Y
  final d = _fixedBytes(BigInt.parse(keyPair.privateScalarHex, radix: 16), 32);
  return <String, dynamic>{
    'kty': 'EC',
    'crv': 'P-256',
    'x': bytesToB64Url(raw.sublist(1, 33)),
    'y': bytesToB64Url(raw.sublist(33, 65)),
    'd': bytesToB64Url(d),
  };
}

/// Rebuilds the identity key pair from a JWK produced by [identityJwk] or
/// by WebCrypto's `exportKey('jwk', …)` on the web client.
Future<E2eeKeyPair> identityFromJwk(Map<String, dynamic> jwk) async {
  final d = readJwkScalar(jwk);
  return importKeyPairFromHex(d);
}

/// Reads the base64url `d` member of [jwk] as a hex scalar.
String readJwkScalar(Map<String, dynamic> jwk) {
  final d = jwk['d'];
  if (d is! String || d.isEmpty) {
    throw const FormatException('JWK missing private scalar');
  }
  final bytes = b64UrlToBytes(d);
  return bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
}

// ── Internal helpers ───────────────────────────────────────────────────────

final Random _random = Random.secure();

Future<Uint8List> _sha256(List<int> input) async {
  // `crypto/sha256` keeps the digest dependency-free of PointyCastle here.
  final digest = SHA256Digest().process(Uint8List.fromList(input));
  return Uint8List.fromList(digest);
}

BigInt _bytesToBigInt(List<int> bytes) {
  var result = BigInt.zero;
  for (final byte in bytes) {
    result = (result << 8) | BigInt.from(byte);
  }
  return result;
}

Uint8List _fixedBytes(BigInt value, int length) {
  final result = Uint8List(length);
  var remaining = value;
  for (var i = length - 1; i >= 0; i--) {
    result[i] = (remaining & BigInt.from(0xff)).toInt();
    remaining >>= 8;
  }
  if (remaining != BigInt.zero) {
    throw ArgumentError.value(value, 'value', 'Value does not fit in $length bytes');
  }
  return result;
}
