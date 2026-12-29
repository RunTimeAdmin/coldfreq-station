// Proves a message came from someone who knows the code word two contacts agreed on.
// It says nothing to anyone else: either of them could have made the proof.
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { equalBytes } from '@noble/ciphers/utils.js';
import { PROOF_SIZE, SLOT_SECONDS } from './crypto.js';
import { derive } from './vault.js';

// A proof is [sent slot u32][first 16 bytes of HMAC-SHA256].
const MAX_WAIT = (12 * 3600) / SLOT_SECONDS; // slots a proof stays good. Must be under 24 hours, which is how long the station refuses a repeat.
const MAX_AHEAD = 2;
const bytes = (text) => new TextEncoder().encode(text);

// People say code words aloud, so capitals and spacing don't count.
export const cleanCodeWord = (word) => word.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');

// Slow on purpose. Someone you wrote to by mistake could try guesses against the proof you sent them.
export const codeKey = (word, signA, signB) =>
  derive(cleanCodeWord(word), bytes(`numbers-station code word v1|${[signA, signB].sort().join('|')}`));

function tag(key, from, to, slot, body) {
  const time = new Uint8Array(4);
  new DataView(time.buffer).setUint32(0, slot);
  // Call signs have a fixed length, so these fields can't run into each other.
  return hmac(sha256, key, Uint8Array.of(...bytes(`numbers-station proof v1|${from}|${to}|`), ...time, ...body)).slice(0, 16);
}

export function prove(key, from, to, slot, body) {
  const proof = new Uint8Array(PROOF_SIZE);
  new DataView(proof.buffer).setUint32(0, slot);
  proof.set(tag(key, from, to, slot, body), 4);
  return proof;
}

export const inTime = (slot, airedSlot) => slot <= airedSlot + MAX_AHEAD && slot >= airedSlot - MAX_WAIT;

export function checkProof(proof, key, from, to, airedSlot, body) {
  const slot = new DataView(proof.buffer, proof.byteOffset).getUint32(0);
  if (!inTime(slot, airedSlot)) return false;
  return equalBytes(proof.subarray(4), tag(key, from, to, slot, body));
}
