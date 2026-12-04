import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/state/quick_login.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    QuickLoginStore.clearPending();
  });

  test('roundtrip: stage, auth success, unlock with the right PIN', () async {
    expect(await QuickLoginStore.hasSaved(), isFalse);

    QuickLoginStore.stagePending(
      username: 'alice',
      password: 'hunter22',
      serverPin: '9911',
      localPin: '482913',
    );
    await QuickLoginStore.onAuthSuccess('alice');

    expect(await QuickLoginStore.hasSaved(), isTrue);
    expect(await QuickLoginStore.savedUsername(), 'alice');

    final wrong = await QuickLoginStore.unlock('000000');
    expect(wrong, isNull);

    final credentials = await QuickLoginStore.unlock('482913');
    expect(credentials, isNotNull);
    expect(credentials!.username, 'alice');
    expect(credentials.password, 'hunter22');
    expect(credentials.serverPin, '9911');
  });

  test('failed login discards staged credentials', () async {
    QuickLoginStore.stagePending(
      username: 'alice',
      password: 'hunter22',
      serverPin: null,
      localPin: '482913',
    );
    QuickLoginStore.onAuthFailure();

    await QuickLoginStore.onAuthSuccess('alice');
    expect(await QuickLoginStore.hasSaved(), isFalse);
  });

  test('account switch without opt-in clears a foreign blob', () async {
    QuickLoginStore.stagePending(
      username: 'alice',
      password: 'hunter22',
      serverPin: null,
      localPin: '482913',
    );
    await QuickLoginStore.onAuthSuccess('alice');
    expect(await QuickLoginStore.hasSaved(), isTrue);

    // Bob logs in without enabling quick login: alice's blob must go.
    await QuickLoginStore.onAuthSuccess('bob');
    expect(await QuickLoginStore.hasSaved(), isFalse);
  });

  test('unlock rejects malformed PINs and missing blobs', () async {
    expect(await QuickLoginStore.unlock('12'), isNull);
    expect(await QuickLoginStore.unlock('abcdef'), isNull);
    expect(await QuickLoginStore.unlock('482913'), isNull);

    await QuickLoginStore.remove();
    expect(await QuickLoginStore.hasSaved(), isFalse);
    expect(await QuickLoginStore.unlock('482913'), isNull);
  });
}
