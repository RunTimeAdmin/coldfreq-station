// Proves which call sign a message came from, using the X25519 half of both people's X-Wing keys. No extra key is needed.
// Only the sender and the recipient can work out the shared secret, so it says nothing to anyone else: either could have made it.
// Two limits. Someone who steals your key can fake messages to you from anybody. And unlike the lock on the message,
// this isn't post-quantum: a post-quantum signature that fits (Falcon) would take two thirds of the packet, and could be shown to others.
import { x25519 } from '@noble/curves/ed25519.js';
import { equalBytes } from '@noble/ciphers/utils.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { shake256 } from '@noble/hashes/sha3.js';
import { inTime } from './codeword.js';
import { SEED_SIZE, SIGNER_SIZE, callSign, toBase32 } from './crypto.js';

// A signer block is [call sign, 100 bits in 13 bytes][sent slot u32][first 16 bytes of HMAC-SHA256].
const SIGN_BYTES = 13;
const TAG_AT = SIGN_BYTES + 4;
const bytes = (text) => new TextEncoder().encode(text);

// X-Wing makes its keys from the seed this way (draft-connolly-cfrg-xwing-kem): 64 bytes for ML-KEM, then 32 for X25519.
const secretHalf = (seed) => shake256(seed, { dkLen: 96 }).slice(64);
const publicHalf = (key) => key.subarray(-32);

// The same 32 bytes for both people. Throws for a public key that isn't usable.
export function sharedKey(seed, theirKey) {
  if (seed.length !== SEED_SIZE) throw new Error('not a seed');
  const secret = secretHalf(seed);
  const shared = x25519.getSharedSecret(secret, publicHalf(theirKey));
  secret.fill(0);
  return hmac(sha256, bytes('coldfreq-signer-v1'), shared);
}

// Both call signs go in, whole and in order. They stand for the full keys, and stop a proof being turned round.
function tag(key, from, to, slot, body) {
  const time = new Uint8Array(4);
  new DataView(time.buffer).setUint32(0, slot);
  return hmac(sha256, key, Uint8Array.of(...bytes(`from ${from} to ${to}|`), ...time, ...body)).slice(0, SIGNER_SIZE - TAG_AT);
}

export function makeSigner(seed, myKey, theirKey, slot, body) {
  const out = new Uint8Array(SIGNER_SIZE);
  out.set(signBytes(myKey));
  new DataView(out.buffer).setUint32(SIGN_BYTES, slot);
  out.set(tag(sharedKey(seed, theirKey), callSign(myKey), callSign(theirKey), slot, body), TAG_AT);
  return out;
}

// The call sign is the first 100 bits of this hash, so the last 4 bits here are cleared.
function signBytes(key) {
  const out = sha256(key).slice(0, SIGN_BYTES);
  out[SIGN_BYTES - 1] &= 0xf0;
  return out;
}

// Who the message says it's from. Not proof of anything until checkSigner agrees.
export const claimedSigner = (block) => toBase32(Uint8Array.of(...block.subarray(0, SIGN_BYTES)), 20).match(/.{4}/g).join('-');

export function checkSigner(block, seed, myKey, theirKey, airedSlot, body) {
  const slot = new DataView(block.buffer, block.byteOffset).getUint32(SIGN_BYTES);
  if (!inTime(slot, airedSlot) || !equalBytes(block.subarray(0, SIGN_BYTES), signBytes(theirKey))) return false;
  try {
    return equalBytes(block.subarray(TAG_AT), tag(sharedKey(seed, theirKey), callSign(theirKey), callSign(myKey), slot, body));
  } catch {
    return false;
  }
}
