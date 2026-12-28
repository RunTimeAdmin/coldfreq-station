import test from 'node:test';
import assert from 'node:assert/strict';
import { newSeed } from '../src/crypto.js';
import { readRecoveryKey, recoveryKey, seedText } from '../src/recovery.js';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const plain = (text) => text.replaceAll('-', '');

test('a recovery key brings back its seed, however it is typed', () => {
  for (let i = 0; i < 200; i++) {
    const seed = newSeed();
    const key = recoveryKey(seed);
    assert.match(key, /^(?:[0-9A-Z]{4}-){13}[0-9A-Z]{2}$/);
    for (const typed of [key, plain(key).toLowerCase(), ` ${key.replaceAll('-', ' ')} `, key.replaceAll('0', 'O').replaceAll('1', 'l')]) assert.deepEqual(readRecoveryKey(typed), { seed, checked: true });
  }
});

test('keys from before the check characters still work', () => {
  // Fixed, so a change that would lock people out of saved keys fails here.
  const seed = Uint8Array.from({ length: 32 }, (_, i) => i * 7);
  const old = '003G-W58W-4CN3-2E1Z-8S6N-8PV2-D5R7-EZM5-HJ9S-N8D8-NYVB-VH6B-TBCG';
  assert.equal(seedText(seed), old);
  assert.equal(recoveryKey(seed), '003G-W58W-4CN3-2E1Z-8S6N-8PV2-D5R7-EZM5-HJ9S-N8D8-NYVB-VH6B-TBCG-6M');
  assert.deepEqual(readRecoveryKey(old), { seed, checked: false });
  for (let i = 0; i < 200; i++) { const s = newSeed(); assert.deepEqual(readRecoveryKey(seedText(s)), { seed: s, checked: false }); }
});

test('typos are caught', () => {
  let missed = 0, tried = 0;
  for (let round = 0; round < 40; round++) {
    const key = plain(recoveryKey(newSeed()));
    for (let i = 0; i < key.length; i++) {
      const wrong = ALPHABET[(ALPHABET.indexOf(key[i]) + 1 + (round % 31)) % 32];
      const typos = [key.slice(0, i) + wrong + key.slice(i + 1)];
      if (key[i] !== key[i + 1] && i < key.length - 1) typos.push(key.slice(0, i) + key[i + 1] + key[i] + key.slice(i + 2));
      for (const typo of typos) { tried++; if (readRecoveryKey(typo)) missed++; }
      assert.equal(readRecoveryKey(key.slice(0, i) + key.slice(i + 1)), null, 'one missing');
    }
  }
  assert.ok(missed < tried / 200, `${missed} of ${tried}`); // about 1 in 1,024 gets past two characters
  for (const bad of ['', 'X', 'U'.repeat(54), `${'0'.repeat(51)}1`]) assert.equal(readRecoveryKey(bad), null);
});
