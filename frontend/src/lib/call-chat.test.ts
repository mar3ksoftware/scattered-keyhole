import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  appendCallChat,
  CALL_CHAT_MAX_CHARS,
  CALL_CHAT_MAX_MESSAGES,
  type CallChatCrypto,
  clipCallChatText,
  decryptCallChatEntry,
  encryptCallChatDm,
  encryptCallChatGroup,
} from './call-chat';
import { decrypt, encrypt, importAesKey } from './e2ee';

// Pairwise crypto fake backed by the real AES-GCM helpers from e2ee.ts:
// both sessions derive the SAME key for a user pair, exactly like the
// production shared session, so round trips exercise real crypto.
function pairCrypto(self: string, store = new Map<string, CryptoKey>()): CallChatCrypto {
  const pairId = (peer: string): string => [self, peer].sort().join(' ');
  const keyWith = async (peer: string): Promise<CryptoKey> => {
    const id = pairId(peer);
    let key = store.get(id);
    if (key === undefined) {
      key = await importAesKey(crypto.getRandomValues(new Uint8Array(32)));
      store.set(id, key);
    }
    return key;
  };
  return {
    hasSharedKey: () => true,
    ensureSelfKey: async () => {},
    encrypt: async (peer, plaintext) => encrypt(plaintext, await keyWith(peer)),
    decrypt: async (peer, ciphertext, iv) => decrypt(ciphertext, iv, await keyWith(peer)),
  };
}

function noSessionCrypto(): CallChatCrypto {
  return {
    hasSharedKey: () => false,
    ensureSelfKey: async () => {},
    encrypt: async () => {
      throw new Error('no session');
    },
    decrypt: async () => {
      throw new Error('no session');
    },
  };
}

test('1:1 call chat round-trips through the pairwise key', async () => {
  const store = new Map<string, CryptoKey>();
  const alice = pairCrypto('alice', store);
  const bob = pairCrypto('bob', store);

  const encrypted = await encryptCallChatDm(alice, 'bob', 'see you on the call');
  assert.ok(encrypted !== null);

  const text = await decryptCallChatEntry(
    bob,
    'alice',
    [{ to: 'bob', ciphertext: encrypted.ciphertext, iv: encrypted.iv }],
    'bob',
  );
  assert.equal(text, 'see you on the call');
});

test('1:1 send is refused without a shared session', async () => {
  const encrypted = await encryptCallChatDm(noSessionCrypto(), 'bob', 'hello');
  assert.equal(encrypted, null);
});

test('call chat plaintext is capped at 500 chars', async () => {
  const store = new Map<string, CryptoKey>();
  const alice = pairCrypto('alice', store);
  const bob = pairCrypto('bob', store);

  const long = 'x'.repeat(CALL_CHAT_MAX_CHARS + 100);
  const encrypted = await encryptCallChatDm(alice, 'bob', long);
  assert.ok(encrypted !== null);
  const text = await decryptCallChatEntry(
    bob,
    'alice',
    [{ to: 'bob', ciphertext: encrypted.ciphertext, iv: encrypted.iv }],
    'bob',
  );
  assert.equal(text?.length, CALL_CHAT_MAX_CHARS);
  assert.equal(clipCallChatText(long).length, CALL_CHAT_MAX_CHARS);
});

test('group fan-out decrypts for every addressed member including self', async () => {
  const store = new Map<string, CryptoKey>();
  const alice = pairCrypto('alice', store);
  const bob = pairCrypto('bob', store);
  const carol = pairCrypto('carol', store);

  const ciphertexts = await encryptCallChatGroup(
    alice,
    'alice',
    ['alice', 'bob', 'carol'],
    'hi all',
  );
  assert.ok(ciphertexts !== null);
  assert.equal(ciphertexts.length, 3);

  const forBob = await decryptCallChatEntry(bob, 'alice', ciphertexts, 'bob');
  assert.equal(forBob, 'hi all');
  const forCarol = await decryptCallChatEntry(carol, 'alice', ciphertexts, 'carol');
  assert.equal(forCarol, 'hi all');
  // The sender's own entry (encrypted to self) decrypts on the echo.
  const forAlice = await decryptCallChatEntry(alice, 'alice', ciphertexts, 'alice');
  assert.equal(forAlice, 'hi all');
});

test('group fan-out without a self entry is refused', async () => {
  const store = new Map<string, CryptoKey>();
  const base = pairCrypto('alice', store);
  const alice: CallChatCrypto = {
    ...base,
    hasSharedKey: (peer) => peer !== 'alice',
  };
  const ciphertexts = await encryptCallChatGroup(alice, 'alice', ['alice', 'bob'], 'hi');
  assert.equal(ciphertexts, null);
});

test('decrypt refuses entries addressed to someone else and bad frames', async () => {
  const store = new Map<string, CryptoKey>();
  const alice = pairCrypto('alice', store);
  const bob = pairCrypto('bob', store);

  const encrypted = await encryptCallChatDm(alice, 'carol', 'secret');
  assert.ok(encrypted !== null);
  const foreign = await decryptCallChatEntry(
    bob,
    'alice',
    [{ to: 'carol', ciphertext: encrypted.ciphertext, iv: encrypted.iv }],
    'bob',
  );
  assert.equal(foreign, null);

  const tampered = await decryptCallChatEntry(
    bob,
    'alice',
    [{ to: 'bob', ciphertext: encrypted.ciphertext, iv: encrypted.iv }],
    'bob',
  );
  assert.equal(tampered, null);
});

test('the transcript is bounded to CALL_CHAT_MAX_MESSAGES', () => {
  let messages = appendCallChat([], {
    id: 'm0',
    fromUsername: 'alice',
    text: 'first',
    at: 1,
    self: true,
  });
  for (let i = 1; i <= CALL_CHAT_MAX_MESSAGES; i += 1) {
    messages = appendCallChat(messages, {
      id: `m${i}`,
      fromUsername: 'alice',
      text: `msg ${i}`,
      at: i + 1,
      self: true,
    });
  }
  assert.equal(messages.length, CALL_CHAT_MAX_MESSAGES);
  assert.equal(messages[0]?.id, 'm1', 'the oldest message fell off the front');
  assert.equal(messages[messages.length - 1]?.id, `m${CALL_CHAT_MAX_MESSAGES}`);
});
