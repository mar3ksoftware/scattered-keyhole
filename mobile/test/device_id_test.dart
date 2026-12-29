// Item 14: stable per-install device identity — cold-start race.
//
// connect() can reach getDeviceId() before preload()'s async preference
// read finishes; the first id seen must win for the WHOLE session (never
// be overwritten by the stored id mid-session).

import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/state/device_id.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  test('an id generated before preload resolves is never replaced', () async {
    SharedPreferences.setMockInitialValues(<String, Object>{
      DeviceIdentity.prefsKey: 'dev_stored_from_last_run',
    });

    // The race: sync read wins the race against the async resolve.
    final raced = DeviceIdentity.getDeviceId();
    expect(raced, isNot('dev_stored_from_last_run'));

    // Resolve completes afterwards — it must NOT swap the cached id.
    await DeviceIdentity.preload();
    final after = DeviceIdentity.getDeviceId();
    expect(after, raced);

    // The stored id stays for the next launch; this session keeps one id.
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString(DeviceIdentity.prefsKey), 'dev_stored_from_last_run');
  });
}
