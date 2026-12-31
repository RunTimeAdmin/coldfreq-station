import test from 'node:test';
import assert from 'node:assert/strict';
import { TWO_PERSON_DAILY_MAX, TWO_PERSON_MAX, combineTwoPerson, formatShare, makeTwoPerson, parseTwoPerson } from '../src/twoperson.js';
import * as c from '../src/crypto.js';
import { DAILY_TEXT_MAX, dayAt, dayKey, openDaily, sealDaily, startDays } from '../src/day-keys.js';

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
  const { packetA, packetB } = makeTwoPerson('Command post test message.', 2);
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

test('halves from before daily keys still open, and every one is the same size', () => {
  const longest = 'é'.repeat(342) + 'x'; // 685 bytes
  assert.equal(c.textSize(longest), TWO_PERSON_MAX);
  for (const text of ['', 'a', '🚢 at noon', longest]) {
    const { packetA, packetB } = makeTwoPerson(text, 2);
    assert.equal(packetA.length, c.TEXT_MAX);
    assert.equal(packetB.length, c.TEXT_MAX);
    assert.equal(combineTwoPerson(parseTwoPerson(packetA), parseTwoPerson(packetB).shareHex), text);
  }
  assert.throws(() => makeTwoPerson(`${longest}x`, 2), /too long/);
});

test('the shorter halves fill a freq locked with a daily key exactly, and open', () => {
  const longest = 'é'.repeat(335) + 'x'; // 671 bytes
  assert.equal(c.textSize(longest), TWO_PERSON_DAILY_MAX);
  const today = dayAt(Date.now()), days = startDays(today), ann = c.keysFromSeed(c.newSeed());
  for (const text of ['', '🚢 at noon', longest]) {
    const { packetA, packetB } = makeTwoPerson(text);
    assert.deepEqual([packetA.length, packetB.length], [DAILY_TEXT_MAX, DAILY_TEXT_MAX]);
    const packet = sealDaily(ann.publicKey, dayKey(days, today).publicKey, today, packetA);
    const half = parseTwoPerson(openDaily(c.open(ann.secretKey, packet).daily, days).text);
    assert.equal(combineTwoPerson(half, parseTwoPerson(packetB).shareHex), text);
    assert.equal(combineTwoPerson(half, half.shareHex), null);
  }
  assert.throws(() => makeTwoPerson(`${longest}x`), /too long/);
  // The two sizes can't stand in for each other.
  const { packetA } = makeTwoPerson('hello');
  for (const bad of [packetA.replace('|3|', '|2|'), packetA.slice(0, -1), `${packetA}A`, packetA.replace('|3|', '|4|')]) assert.equal(parseTwoPerson(bad), null);
});

test('messages from the first version still open', () => {
  // Made by the code from before version 2.
  const packetA = 'CF2P|1|5BE49641|A|53FD4C613802B84C5455BAC04D8C8D156E6F74EBD239CE3BC73169401F6C53E3|b4e2bbc1d483f165473b5f1574b984f5a62a3abc8cfc3059fc85d2b25a63391e0c887678b165b42e991dc8a3562a42';
  const packetB = 'CF2P|1|5BE49641|B|0690814F4EB503561EA1952B6F969F662A8A325F9B81EDCFD342D8D37D0866C8|b4e2bbc1d483f165473b5f1574b984f5a62a3abc8cfc3059fc85d2b25a63391e0c887678b165b42e991dc8a3562a42';
  assert.equal(combineTwoPerson(parseTwoPerson(packetA), parseTwoPerson(packetB).shareHex), 'Old drop: meet at the pier 🚢');
});

test('a damaged drop is not taken for one, or does not open', () => {
  const { packetA, halfB } = makeTwoPerson('hello', 2);
  for (const bad of ['', 'CF2P|2|', packetA.slice(0, -1), `${packetA}A`, packetA.replace('|2|', '|3|'), packetA.replace('|2|', '|1|'), packetA.replace('|A|', '|C|'), `${packetA.slice(0, -1)}=`, `${packetA}|x`]) assert.equal(parseTwoPerson(bad), null);
  const flipped = parseTwoPerson(packetA.slice(0, 500) + (packetA[500] === 'A' ? 'B' : 'A') + packetA.slice(501));
  assert.equal(combineTwoPerson(flipped, halfB), null);
});

test('wrong drop ID prefix is rejected', () => {
  const { packetA, halfB } = makeTwoPerson('Check drop ID');
  const envA = parseTwoPerson(packetA);
  assert.equal(combineTwoPerson(envA, `FFFFFFFF-${halfB}`), null);
});
