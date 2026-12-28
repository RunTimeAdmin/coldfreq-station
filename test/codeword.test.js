import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/crypto.js';
import { checkProof, codeKey, prove } from '../src/codeword.js';

const person = () => { const k = c.keysFromSeed(c.newSeed()); return { ...k, sign: c.callSign(k.publicKey) }; };
const [ann, bob, eve] = [person(), person(), person()];
const [key, same, wrong] = await Promise.all([
  codeKey('Purple ferry  nine lamps', ann.sign, bob.sign),
  codeKey(' purple ferry nine lamps', bob.sign, ann.sign),
  codeKey('purple ferry nine lamp', ann.sign, bob.sign),
]);
const NOW = 60_000_000;
const packet = c.seal(bob.publicKey, 'noon 🚢', (body) => prove(key, ann.sign, bob.sign, NOW, body));
const got = c.open(bob.secretKey, packet);
const check = (o = {}) => {
  const { proof, key: k, from, to, aired, body } = { proof: got.proof, key: same, from: ann.sign, to: bob.sign, aired: NOW + 3, body: got.body, ...o };
  return checkProof(proof, k, from, to, aired, body);
};

test('both people get the same key, whatever the order, capitals or spacing', () => {
  assert.deepEqual(key, same);
  assert.notDeepEqual(key, wrong);
});

test('a proof holds for the right sender and the message is intact', () => {
  assert.equal(got.text, 'noon 🚢');
  assert.equal(check(), true);
});

test('a proof fails with a wrong word, sender, recipient or text', () => {
  assert.equal(check({ key: wrong }), false);
  assert.equal(check({ from: eve.sign }), false);
  assert.equal(check({ to: eve.sign }), false);
  assert.equal(check({ body: new TextEncoder().encode('one 🚢') }), false);
});

test('a message cannot be bounced back to the person who wrote it', () => {
  assert.equal(check({ from: bob.sign, to: ann.sign }), false);
});

test('changing any byte of a proof breaks it', () => {
  for (let i = 0; i < c.PROOF_SIZE; i++) {
    const proof = got.proof.slice();
    proof[i] ^= 1;
    assert.equal(check({ proof }), false, `byte ${i}`);
  }
});

test('an old message aired again later is not proven', () => {
  assert.equal(check({ aired: NOW + 1440 }), true);
  assert.equal(check({ aired: NOW + 1441 }), false);
  assert.equal(check({ aired: NOW - 3 }), false);
});

test('a message without a proof says so', () => {
  assert.equal(c.open(bob.secretKey, c.seal(bob.publicKey, 'hi')).proof, null);
});
