// Message format. Every packet on air is exactly PACKET_SIZE bytes:
//   X-Wing ciphertext (1120) | ChaCha20-Poly1305 of [length u16][text][zero padding] (TEXT_MAX + 2 + 16)
// The top bit of the length means the last PROOF_SIZE bytes of padding hold a proof from codeword.js.
// X-Wing (ML-KEM-768 + X25519) makes a fresh secret per packet, so the nonce can be fixed.
import { ml_kem768_x25519 as kem } from '@noble/post-quantum/hybrid.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sha256 } from '@noble/hashes/sha2.js';

export const TEXT_MAX = 1000; // bytes of UTF-8, not characters
export const PROOF_SIZE = 20;
export const PUBLIC_KEY_SIZE = 1216;
export const SEED_SIZE = 32;
export const SLOT_SECONDS = 30;
const KEM_SIZE = 1120;
export const PACKET_SIZE = KEM_SIZE + TEXT_MAX + 2 + 16;
const HAS_PROOF = 0x8000;
const NONCE = new Uint8Array(12);
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32: no I, L, O or U

export const newSeed = () => crypto.getRandomValues(new Uint8Array(SEED_SIZE));
export const keysFromSeed = (seed) => kem.keygen(seed);

// The call sign is a hash of the public key, so the server cannot swap in a different key.
export function callSign(publicKey) {
  return toBase32(sha256(publicKey), 20).match(/.{4}/g).join('-');
}

export function normalizeCallSign(input) {
  const s = String(input).slice(0, 60).toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  return s.length === 20 && [...s].every((c) => ALPHABET.includes(c)) ? s.match(/.{4}/g).join('-') : null;
}

// Invite links carry the call sign after the #, which browsers don't send to the server.
// With the key in it too, a link works even when the station's list has dropped the call sign.
export const inviteLink = (origin, sign, key) => `${origin}/#to=${sign}${key ? `&key=${btoa(String.fromCharCode(...key)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')}` : ''}`;

// What an invite link holds: { sign, key, cut }, null if it's damaged, undefined if this isn't an invite.
// key is null unless it's whole, belongs to the call sign and can be sealed to. cut says there was one and it's no good,
// most likely because an app cut the link short.
export function readInviteLink(hash) {
  const fields = new URLSearchParams(hash.slice(1, 2000));
  const to = fields.get('to');
  if (to === null) return undefined;
  const sign = /^[0-9A-Za-z-]+$/.test(to) ? normalizeCallSign(to) : null;
  if (!sign) return null;
  const text = fields.get('key');
  if (text === null) return { sign, key: null, cut: false };
  try {
    const key = Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
    if (key.length !== PUBLIC_KEY_SIZE || callSign(key) !== sign) return { sign, key: null, cut: true };
    seal(key, '');
    return { sign, key, cut: false };
  } catch {
    return { sign, key: null, cut: true };
  }
}

export function toBase32(bytes, chars) {
  let out = '', acc = 0, bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(acc >> bits) & 31];
      if (out.length === chars) return out;
    }
    acc &= (1 << bits) - 1;
  }
  return out;
}

export const textSize = (text) => new TextEncoder().encode(text).length;

// makeProof, if given, gets the encoded text and returns PROOF_SIZE bytes.
export function seal(publicKey, text, makeProof) {
  const body = new TextEncoder().encode(text);
  if (body.length > TEXT_MAX - (makeProof ? PROOF_SIZE : 0)) throw new Error('Message is too long');
  const plain = new Uint8Array(TEXT_MAX + 2);
  new DataView(plain.buffer).setUint16(0, body.length | (makeProof ? HAS_PROOF : 0));
  plain.set(body, 2);
  if (makeProof) plain.set(makeProof(body), plain.length - PROOF_SIZE);
  const { cipherText, sharedSecret } = kem.encapsulate(publicKey);
  const packet = new Uint8Array(PACKET_SIZE);
  packet.set(cipherText);
  packet.set(chacha20poly1305(sharedSecret, NONCE, cipherText).encrypt(plain), KEM_SIZE);
  return packet;
}

// Returns { text, body, proof }, or null when the packet is for someone else. Both look the same from outside.
export function open(secretKey, packet) {
  if (packet.length !== PACKET_SIZE) return null;
  try {
    const head = packet.subarray(0, KEM_SIZE);
    const plain = chacha20poly1305(kem.decapsulate(head, secretKey), NONCE, head).decrypt(packet.subarray(KEM_SIZE));
    const head16 = new DataView(plain.buffer, plain.byteOffset).getUint16(0);
    const size = head16 & ~HAS_PROOF;
    const proof = head16 & HAS_PROOF ? plain.slice(-PROOF_SIZE) : null;
    if (size > TEXT_MAX - (proof ? PROOF_SIZE : 0)) return null;
    const body = plain.slice(2, 2 + size);
    return { text: new TextDecoder().decode(body), body, proof };
  } catch {
    return null;
  }
}

// A real message to a key nobody keeps. Random bytes would be easier to tell apart from real traffic.
export const decoy = () => seal(keysFromSeed(newSeed()).publicKey, '');

export const fingerprint = (packet) => sha256(packet);

// The 25 digits the voice reads: five groups of five, taken from the packet's fingerprint.
export function groups(packet) {
  const view = new DataView(fingerprint(packet).buffer);
  return Array.from({ length: 5 }, (_, i) => String(view.getUint32(i * 4) % 100000).padStart(5, '0'));
}
