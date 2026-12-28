import test from 'node:test';
import assert from 'node:assert/strict';
import { combineTwoPerson, formatShare, makeTwoPerson, parseTwoPerson } from '../src/twoperson.js';
import * as c from '../src/crypto.js';

test('two-person drop opens only when both halves are combined', () => {
  const { dropId, packetA, packetB } = makeTwoPerson('Launch window opens at 04:00 UTC.');
  const envA = parseTwoPerson(packetA);
  const envB = parseTwoPerson(packetB);
  assert.ok(envA && envB);
  assert.equal(envA.dropId, dropId);
  assert.equal(envA.role, 'A');
  assert.equal(envB.role, 'B');
  // Alone or with wrong half, decryption fails.
  assert.equal(combineTwoPerson(envA, envA.shareHex), null);
  assert.equal(combineTwoPerson(envA, '0'.repeat(64)), null);
  // With partner's formatted or raw half, decryption succeeds.
  assert.equal(combineTwoPerson(envA, formatShare(dropId, envB.shareHex)), 'Launch window opens at 04:00 UTC.');
  assert.equal(combineTwoPerson(envB, envA.shareHex), 'Launch window opens at 04:00 UTC.');
});

test('two-person packets fit inside standard X-Wing packets', () => {
  const { packetA, packetB } = makeTwoPerson('Command post test message.');
  const ann = c.keysFromSeed(c.newSeed());
  const bob = c.keysFromSeed(c.newSeed());
  const sealedA = c.seal(ann.publicKey, packetA);
  const sealedB = c.seal(bob.publicKey, packetB);
  assert.equal(sealedA.length, c.PACKET_SIZE);
  assert.equal(sealedB.length, c.PACKET_SIZE);
  const envA = parseTwoPerson(c.open(ann.secretKey, sealedA).text);
  const envB = parseTwoPerson(c.open(bob.secretKey, sealedB).text);
  assert.equal(combineTwoPerson(envA, envB.shareHex), 'Command post test message.');
});

test('wrong drop ID prefix is rejected', () => {
  const { packetA, halfB } = makeTwoPerson('Check drop ID');
  const envA = parseTwoPerson(packetA);
  assert.equal(combineTwoPerson(envA, `FFFFFFFF-${halfB}`), null);
});
