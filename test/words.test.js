import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/crypto.js';
import { WORDS, newWords, readWords, wordKeys, wordReader } from '../src/words.js';

test('the word list has 2,048 different words, and no two are one typo apart', () => {
  assert.equal(WORDS.length, 2048); // a power of two, or picking by remainder would favor some words
  assert.equal(new Set(WORDS).size, 2048);
  assert.ok(WORDS.every((w) => /^[a-z]{3,9}$/.test(w)));
  const oneOff = (a, b) => { // one letter added, dropped or changed, or two swapped
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0;
    while (i < a.length && a[i] === b[i]) i++;
    while (j < Math.min(a.length, b.length) - i && a.at(-1 - j) === b.at(-1 - j)) j++;
    const x = a.slice(i, a.length - j), y = b.slice(i, b.length - j);
    return Math.max(x.length, y.length) < 2 || (x.length === 2 && x === [...y].reverse().join(''));
  };
  assert.ok(oneOff('cat', 'cart') && oneOff('form', 'from') && !oneOff('form', 'farms'));
  for (let i = 0; i < WORDS.length; i++) for (let j = i + 1; j < WORDS.length; j++) assert.ok(!oneOff(WORDS[i], WORDS[j]), `${WORDS[i]} ${WORDS[j]}`);
});

test('words open the freq locked to them, however they were typed, and other words do not', async () => {
  const words = newWords();
  const { publicKey } = await wordKeys(words);
  const packet = c.seal(publicKey, 'Meet me at the pier.');
  assert.equal(packet.length, c.PACKET_SIZE);
  const typed = readWords(` ${words.toUpperCase().split(' ').join(',\n')}. `);
  assert.deepEqual(typed, { words });
  assert.equal(c.open((await wordKeys(typed.words)).secretKey, packet).text, 'Meet me at the pier.');
  const other = words.split(' ').reverse().join(' ');
  if (other !== words) assert.equal(c.open((await wordKeys(other)).secretKey, packet), null);
});

test('a wrong word, too few or a wallet phrase is caught before any searching', () => {
  const five = WORDS.slice(0, 5);
  assert.match(readWords('').problem, /all 5/);
  assert.match(readWords(five.slice(1).join(' ')).problem, /all 5/);
  assert.match(readWords([...five.slice(1), 'lantren'].join(' ')).problem, /"lantren"/);
  assert.match(readWords([...five, ...five, 'abandon', 'abandon'].join(' ')).problem, /recovery phrase/);
});

test('these words always make this key, or freqs already on air could not be opened', async () => {
  assert.equal(c.callSign((await wordKeys('copper lantern seven canoe owl')).publicKey), 'Y94X-T6P6-T75P-Z2ME-ZFTG');
  assert.equal(c.callSign((await wordKeys('copper lantern seven canoe owl', 20818)).publicKey), 'MH9V-3MGA-MS9F-ZJ4K-BAH8');
});

test('a reader tries the day a freq aired, the day before if it could have waited, and no day', async () => {
  const words = newWords(), keysAt = wordReader(words);
  const at = (hours) => 20818 * 2880 + hours * 120;
  const days = async (...list) => Promise.all(list.map(async (day) => (await wordKeys(words, day)).secretKey));
  assert.deepEqual(await keysAt(at(2)), await days(undefined, 20817, 20818));
  assert.deepEqual(await keysAt(at(13)), await days(undefined, 20818));
});
