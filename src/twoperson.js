// Two-Person Rule (2-of-2 split-knowledge messages).
// A message is encrypted with a random 32-byte key K, then K is split into
// Share A and Share B (Share A XOR Share B = K). Each officer receives one
// standard X-Wing packet holding the ciphertext and their half of K.
// Neither officer can decrypt a single byte without the other's key half.
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

const KEY_SIZE = 32;
const DROP_SIZE = 4;
const NONCE = new Uint8Array(12);

// Version 2 is base64 and always the same size, so a half doesn't show how long the message is:
//   CF2P|2|DROP ID|A or B|half of K (43)|ChaCha20-Poly1305 of [length u16][text][zero padding] (938), TEXT_MAX characters in all
// Version 3 is the same with 14 bytes less text (919), so it fits a freq locked with a daily key, DAILY_TEXT_MAX characters in all.
// It's the only one we send. We still read version 2, for saved messages and pages from before that.
// Version 1 was hex with no padding. Saved messages can still be in it, so we go on reading it.
export const TWO_PERSON_MAX = 685; // bytes of UTF-8
export const TWO_PERSON_DAILY_MAX = 671;
const SHARE_CHARS = 43;
const CIPHER_CHARS = { 2: 938, 3: 919 };

const xor = (a, b) => Uint8Array.from(a, (v, i) => v ^ b[i]);
const aadOf = (version, dropId) => new TextEncoder().encode(`coldfreq-2p-v${version}|${dropId}`);
const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/=/g, '');
const base64ToHex = (text) => bytesToHex(Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0)));

export function makeTwoPerson(plaintext, version = 3) {
  const max = version === 3 ? TWO_PERSON_DAILY_MAX : TWO_PERSON_MAX;
  const text = new TextEncoder().encode(plaintext);
  if (text.length > max) throw new Error('Message is too long');
  const padded = new Uint8Array(2 + max);
  new DataView(padded.buffer).setUint16(0, text.length);
  padded.set(text, 2);
  const dropId = bytesToHex(crypto.getRandomValues(new Uint8Array(DROP_SIZE))).toUpperCase();
  const key = crypto.getRandomValues(new Uint8Array(KEY_SIZE));
  const shareA = crypto.getRandomValues(new Uint8Array(KEY_SIZE));
  const shareB = xor(key, shareA);
  const cipher = toBase64(chacha20poly1305(key, NONCE, aadOf(version, dropId)).encrypt(padded));
  return {
    dropId,
    halfA: bytesToHex(shareA).toUpperCase(),
    halfB: bytesToHex(shareB).toUpperCase(),
    packetA: `CF2P|${version}|${dropId}|A|${toBase64(shareA)}|${cipher}`,
    packetB: `CF2P|${version}|${dropId}|B|${toBase64(shareB)}|${cipher}`,
  };
}

export function parseTwoPerson(text) {
  if (typeof text !== 'string') return null;
  const parts = text.split('|');
  if (parts.length !== 6 || parts[0] !== 'CF2P') return null;
  const [, version, dropId, role, share, cipher] = parts;
  if (!/^[0-9A-F]{8}$/.test(dropId)) return null;
  if (role !== 'A' && role !== 'B') return null;
  if (version === '2' || version === '3') {
    if (share.length !== SHARE_CHARS || cipher.length !== CIPHER_CHARS[version] || !/^[A-Za-z0-9+/]+$/.test(share + cipher)) return null;
    return { version: Number(version), dropId, role, shareHex: base64ToHex(share).toUpperCase(), cipherHex: base64ToHex(cipher) };
  }
  if (version !== '1' || !/^[0-9A-F]{64}$/.test(share)) return null;
  if (!/^[0-9a-f]{32,}$/.test(cipher) || cipher.length % 2 !== 0) return null;
  return { version: 1, dropId, role, shareHex: share, cipherHex: cipher };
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
    const plain = chacha20poly1305(key, NONCE, aadOf(envelope.version, envelope.dropId)).decrypt(hexToBytes(envelope.cipherHex));
    if (envelope.version === 1) return new TextDecoder().decode(plain);
    const size = new DataView(plain.buffer, plain.byteOffset).getUint16(0);
    return size > plain.length - 2 ? null : new TextDecoder().decode(plain.subarray(2, 2 + size));
  } catch {
    return null;
  }
}
