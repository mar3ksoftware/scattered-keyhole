// Item 14: key-sync export/import roundtrip — a linked device adopts the
// primary's identity and peer keys, so existing conversations keep working
// without any wire change. The export shape must match the web client's
// KeySyncExport ({v, identity:{publicKey, privateKey}, pq?, peers}).

import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/crypto/e2ee_session.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  setUp(() => SharedPreferences.setMockInitialValues(<String, Object>{}));

  test('export carries the identity JWKs and every peer record', () async {
    final primary = E2eeSession();
    final peer = E2eeSession();
    final peerPub = await peer.getPublicKey();
    await primary.deriveSharedSecret('bob', peerPub);
    final payload = await primary.encrypt('bob', 'hello linked device');
    // The peer's key is in place so the export has something to carry.
    expect(primary.hasSharedKey('bob'), isTrue);

    final state = await primary.exportState();
    expect(state['v'], 1);
    final identity = state['identity'] as Map<String, dynamic>;
    expect(identity['publicKey'], isA<Map<String, dynamic>>());
    expect(identity['privateKey'], isA<Map<String, dynamic>>());
    expect((identity['publicKey'] as Map)['crv'], 'P-256');

    final peers = state['peers'] as List<dynamic>;
    final bob = peers.cast<Map<String, dynamic>>().singleWhere((p) => p['peer'] == 'bob');
    expect(bob['sharedKey'], isA<String>());
    expect(bob['publicKey'], peerPub);
    expect(payload.ciphertext, isNotEmpty);
  });

  test('import adopts the identity and peer keys on a fresh device', () async {
    final primary = E2eeSession();
    final peer = E2eeSession();
    await primary.deriveSharedSecret('bob', await peer.getPublicKey());
    final exported = await primary.exportState();
    final primaryPub = await primary.getPublicKey();

    // Wipe storage: the linked device starts with nothing.
    SharedPreferences.setMockInitialValues(<String, Object>{});
    final linked = E2eeSession();
    expect(await linked.getPublicKey(), isNot(primaryPub));

    await linked.importState(exported);

    // Same identity: peers keep encrypting to the same public key.
    expect(await linked.getPublicKey(), primaryPub);
    expect(linked.hasSharedKey('bob'), isTrue);

    // The shared key is byte-identical, so cross-decryption works.
    final fromPrimary = await primary.encrypt('bob', 'roundtrip');
    expect(
      await linked.decrypt('bob', fromPrimary.ciphertext, fromPrimary.iv),
      'roundtrip',
    );
    // The peer session derives its side of the key to decrypt the reply.
    await peer.deriveSharedSecret('me', primaryPub);
    final fromLinked = await linked.encrypt('bob', 'back the other way');
    expect(
      await peer.decrypt('bob', fromLinked.ciphertext, fromLinked.iv),
      'back the other way',
    );
  });

  test('import persists the adopted identity across sessions', () async {
    final primary = E2eeSession();
    await primary.deriveSharedSecret('bob', await E2eeSession().getPublicKey());
    final exported = await primary.exportState();
    final primaryPub = await primary.getPublicKey();

    SharedPreferences.setMockInitialValues(<String, Object>{});
    final linked = E2eeSession();
    await linked.importState(exported);

    // A brand-new session (app restart) reloads the imported identity.
    final restarted = E2eeSession();
    await restarted.ensureLoaded();
    expect(await restarted.getPublicKey(), primaryPub);
    expect(restarted.hasSharedKey('bob'), isTrue);
  });

  test('import rejects unknown versions and missing identities', () async {
    final session = E2eeSession();
    await expectLater(
      session.importState(<String, dynamic>{'v': 2}),
      throwsA(isA<FormatException>()),
    );
    await expectLater(
      session.importState(<String, dynamic>{'v': 1}),
      throwsA(isA<FormatException>()),
    );
    await expectLater(
      session.importState(<String, dynamic>{
        'v': 1,
        'identity': <String, dynamic>{'publicKey': <String, dynamic>{}},
      }),
      throwsA(isA<FormatException>()),
    );
  });

  test('export JSON survives the wire encoding used by device:pair:approve', () async {
    final primary = E2eeSession();
    await primary.deriveSharedSecret('bob', await E2eeSession().getPublicKey());
    final state = await primary.exportState();
    // The controller jsonEncodes this string into the key-sync channel.
    final wire = jsonEncode(state);
    expect(wire.length, lessThan(264 * 1024), reason: '264 KiB cap');
    final decoded = jsonDecode(wire) as Map<String, dynamic>;
    expect(decoded['v'], 1);
    expect(decoded['peers'], isA<List<dynamic>>());
  });
}
