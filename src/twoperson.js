// Two-Person Rule (2-of-2 split-knowledge messages).
// A message is encrypted with a random 32-byte key K, then K is split into
// Share A and Share B (Share A XOR Share B = K). Each officer receives one
// standard X-Wing packet holding the ciphertext and their half of K.
// Neither officer can decrypt a single byte without the other's key half.
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

const PREFIX = 'CF2P|1|';
const KEY_SIZE = 32;
const DROP_SIZE = 4;
const NONCE = new Uint8Array(12);

const xor = (a, b) => Uint8Array.from(a, (v, i) => v ^ b[i]);
const aadOf = (dropId) => new TextEncoder().encode(`coldfreq-2p-v1|${dropId}`);

export const TWO_PERSON_OVERHEAD = 180; // conservative byte budget inside TEXT_MAX

export function makeTwoPerson(plaintext) {
  const dropId = bytesToHex(crypto.getRandomValues(new Uint8Array(DROP_SIZE))).toUpperCase();
  const key = crypto.getRandomValues(new Uint8Array(KEY_SIZE));
  const shareA = crypto.getRandomValues(new Uint8Array(KEY_SIZE));
  const shareB = xor(key, shareA);
  const cipher = chacha20poly1305(key, NONCE, aadOf(dropId)).encrypt(new TextEncoder().encode(plaintext));
  const cipherHex = bytesToHex(cipher);
  const halfA = bytesToHex(shareA).toUpperCase();
  const halfB = bytesToHex(shareB).toUpperCase();
  return {
    dropId,
    halfA,
    halfB,
    packetA: `${PREFIX}${dropId}|A|${halfA}|${cipherHex}`,
    packetB: `${PREFIX}${dropId}|B|${halfB}|${cipherHex}`,
  };
}

export function parseTwoPerson(text) {
  if (typeof text !== 'string' || !text.startsWith(PREFIX)) return null;
  const parts = text.slice(PREFIX.length).split('|');
  if (parts.length !== 4) return null;
  const [dropId, role, shareHex, cipherHex] = parts;
  if (!/^[0-9A-F]{8}$/.test(dropId)) return null;
  if (role !== 'A' && role !== 'B') return null;
  if (!/^[0-9A-F]{64}$/.test(shareHex)) return null;
  if (!/^[0-9a-f]{32,}$/.test(cipherHex) || cipherHex.length % 2 !== 0) return null;
  return { dropId, role, shareHex, cipherHex };
}

export function formatShare(dropId, shareHex) {
  return `${dropId}-${shareHex.match(/.{8}/g).join('-')}`;
}

export function parseShareInput(input, expectedDropId) {
  const clean = String(input ?? '').toUpperCase().replace(/[^0-9A-F]/g, '');
  if (clean.length === 72) {
    const drop = clean.slice(0, 8);
    if (expectedDropId && drop !== expectedDropId) return null;
    return clean.slice(8);
  }
  if (clean.length === 64) return clean;
  return null;
}

export function combineTwoPerson(envelope, partnerShareInput) {
  const otherHex = parseShareInput(partnerShareInput, envelope.dropId);
  if (!otherHex) return null;
  try {
    const key = xor(hexToBytes(envelope.shareHex.toLowerCase()), hexToBytes(otherHex.toLowerCase()));
    const plain = chacha20poly1305(key, NONCE, aadOf(envelope.dropId)).decrypt(hexToBytes(envelope.cipherHex));
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}
