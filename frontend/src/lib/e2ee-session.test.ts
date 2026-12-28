import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportKeyPairJwk, generateKeyPair } from './e2ee';
import { E2eeSession } from './e2ee-session';

// node --test has no indexedDB: persistence helpers no-op, which is exactly
// the environment where importState must still validate and adopt the state.

async function makeIdentity() {
  const pair = await generateKeyPair();
  return exportKeyPairJwk(pair);
}

test('importState adopts the identity and peer records', async () => {
  const session = new E2eeSession();
  const before = await session.getPublicKey();

  await session.importState({
    v: 1,
    identity: await makeIdentity(),
    peers: [{ peer: 'bob', publicKey: 'cHVibGlj' }],
  });

  assert.notEqual(await session.getPublicKey(), before);
  assert.equal(session.getPeerPublicKey('bob'), 'cHVibGlj');
});

test('importState rejects a payload without a peers array', async () => {
  const session = new E2eeSession();
  const identity = await makeIdentity();
  const before = await session.getPublicKey();

  await assert.rejects(
    () =>
      session.importState({
        v: 1,
        identity,
        // Malformed: peers missing entirely (a server-side or decode bug
        // must not silently wipe the peer map by iterating undefined).
        peers: undefined as unknown as [],
      }),
    /peers array/,
  );

  // Validation runs before any state is touched — a rejected import must
  // leave the session exactly as it was.
  assert.equal(await session.getPublicKey(), before);
});

test('importState skips malformed peer records without failing', async () => {
  const session = new E2eeSession();
  await session.importState({
    v: 1,
    identity: await makeIdentity(),
    peers: [
      null as unknown as { peer: string },
      { peer: 42 as unknown as string },
      { peer: 'carol', publicKey: 'cGFubmlj' },
    ],
  });

  assert.equal(session.getPeerPublicKey('carol'), 'cGFubmlj');
});
