import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/crypto.js';

const ann = c.keysFromSeed(c.newSeed());
const bob = c.keysFromSeed(c.newSeed());

test('only the recipient can open a packet', () => {
  const p = c.seal(ann.publicKey, 'the ship is in 🚢');
  assert.equal(c.open(ann.secretKey, p).text, 'the ship is in 🚢');
  assert.equal(c.open(bob.secretKey, p), null);
});

test('every packet is the same size, whatever it holds', () => {
  for (const p of [c.seal(ann.publicKey, ''), c.seal(ann.publicKey, 'x'.repeat(1000)), c.seal(ann.publicKey, 'x'.repeat(980), () => new Uint8Array(20)), c.decoy()])
    assert.equal(p.length, c.PACKET_SIZE);
});

test('the size limit counts bytes, not characters', () => {
  assert.throws(() => c.seal(ann.publicKey, 'x'.repeat(1001)));
  assert.throws(() => c.seal(ann.publicKey, '🚢'.repeat(251)));
  assert.throws(() => c.seal(ann.publicKey, 'x'.repeat(981), () => new Uint8Array(20)));
});

test('changing any part of a packet breaks it', () => {
  const p = c.seal(ann.publicKey, 'hello');
  for (const i of [0, 1087, 1088, 1119, 1120, c.PACKET_SIZE - 1]) {
    const bad = p.slice();
    bad[i] ^= 1;
    assert.equal(c.open(ann.secretKey, bad), null, `byte ${i}`);
  }
  assert.equal(c.open(ann.secretKey, p.subarray(1)), null);
});

test('the same text never makes the same packet', () => {
  assert.notDeepEqual(c.seal(ann.publicKey, 'hi'), c.seal(ann.publicKey, 'hi'));
});

test('a seed always gives the same call sign, and typing slips are forgiven', () => {
  const seed = c.newSeed();
  const sign = c.callSign(c.keysFromSeed(seed).publicKey);
  assert.equal(c.callSign(c.keysFromSeed(seed).publicKey), sign);
  assert.match(sign, /^([0-9A-Z]{4}-){4}[0-9A-Z]{4}$/);
  assert.equal(c.normalizeCallSign(` ${sign.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o')} `), sign);
  assert.equal(c.normalizeCallSign('nope'), null);
  assert.notEqual(c.callSign(ann.publicKey), c.callSign(bob.publicKey));
});

test('an invite link carries the call sign after the #', () => {
  const sign = c.callSign(ann.publicKey);
  const url = new URL(c.inviteLink('https://station.example', sign));
  assert.equal(url.pathname + url.search, '/');
  assert.deepEqual(c.readInviteLink(url.hash), { sign, key: null, cut: false });
  assert.equal(c.readInviteLink('#to=nope'), null);
  assert.equal(c.readInviteLink('#to=<img src=x onerror=alert(1)>'), null);
  assert.equal(c.readInviteLink(''), undefined);
  assert.equal(c.readInviteLink('#terms'), undefined);
});

test('an invite link can carry the key, which only counts if it is whole and belongs to the call sign', () => {
  const sign = c.callSign(ann.publicKey);
  const { hash } = new URL(c.inviteLink('https://station.example', sign, ann.publicKey));
  assert.deepEqual(c.readInviteLink(hash), { sign, key: ann.publicKey, cut: false });
  assert.deepEqual(c.readInviteLink(hash.slice(0, -40)), { sign, key: null, cut: true }, 'cut short by an app');
  const other = c.keysFromSeed(c.newSeed()).publicKey;
  assert.deepEqual(c.readInviteLink(new URL(c.inviteLink('https://station.example', sign, other)).hash), { sign, key: null, cut: true }, "somebody else's key");
  const broken = new Uint8Array(c.PUBLIC_KEY_SIZE).fill(255);
  assert.equal(c.readInviteLink(new URL(c.inviteLink('https://station.example', c.callSign(broken), broken)).hash).key, null, 'nothing can be sealed to it');
});

test('the voice reads five groups of five digits', () => {
  const g = c.groups(c.decoy());
  assert.equal(g.length, 5);
  for (const x of g) assert.match(x, /^\d{5}$/);
});
