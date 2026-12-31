// Message format. Every packet on air is exactly PACKET_SIZE bytes:
//   X-Wing ciphertext (1120) | ChaCha20-Poly1305 of [length u16][text][zero padding] (TEXT_MAX + 2 + 16)
// The top bit of the length means the last PROOF_SIZE bytes of padding hold a proof from codeword.js.
// The SIGNER_SIZE bytes before that can hold one from signer.js. They're zeros otherwise. There's no flag for it, because
// pages from before it would take one for a damaged packet. They ignore the padding, and show the message without the sender.
// A length of DAILY means the text is locked again with a key for one day, see day-keys.js: [DAILY u16][day u8][box].
// No ordinary length can be that number, so pages from before daily keys take one for a damaged packet.
// X-Wing (ML-KEM-768 + X25519) makes a fresh secret per packet, so the nonce can be fixed.
import { ml_kem768_x25519 as kem } from '@noble/post-quantum/hybrid.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sha256 } from '@noble/hashes/sha2.js';

export const TEXT_MAX = 1000; // bytes of UTF-8, not characters
export const PROOF_SIZE = 20;
export const SIGNER_SIZE = 33;
export const PUBLIC_KEY_SIZE = 1216;
export const SEED_SIZE = 32;
export const SLOT_SECONDS = 30;
export const KEM_SIZE = 1120;
export const PACKET_SIZE = KEM_SIZE + TEXT_MAX + 2 + 16;
const HAS_PROOF = 0x8000;
export const DAILY = 0xffff;
export const NONCE = new Uint8Array(12);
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

// makeProof and makeSigner, if given, get the encoded text and return PROOF_SIZE and SIGNER_SIZE bytes.
export function packBody(max, text, makeProof, makeSigner) {
  const body = new TextEncoder().encode(text);
  if (body.length > max - (makeProof ? PROOF_SIZE : 0) - (makeSigner ? SIGNER_SIZE : 0)) throw new Error('Message is too long');
  const plain = new Uint8Array(max + 2);
  new DataView(plain.buffer).setUint16(0, body.length | (makeProof ? HAS_PROOF : 0));
  plain.set(body, 2);
  if (makeProof) plain.set(makeProof(body), plain.length - PROOF_SIZE);
  if (makeSigner) plain.set(makeSigner(body), plain.length - (makeProof ? PROOF_SIZE : 0) - SIGNER_SIZE);
  return plain;
}

export function seal(publicKey, text, makeProof, makeSigner) {
  const plain = packBody(TEXT_MAX, text, makeProof, makeSigner);
  const { cipherText, sharedSecret } = kem.encapsulate(publicKey);
  const packet = new Uint8Array(PACKET_SIZE);
  packet.set(cipherText);
  packet.set(chacha20poly1305(sharedSecret, NONCE, cipherText).encrypt(plain), KEM_SIZE);
  return packet;
}

export function readBody(plain) {
  const head16 = new DataView(plain.buffer, plain.byteOffset).getUint16(0);
  const size = head16 & ~HAS_PROOF;
  const proof = head16 & HAS_PROOF ? plain.slice(-PROOF_SIZE) : null;
  if (size > plain.length - 2 - (proof ? PROOF_SIZE : 0)) return null;
  const body = plain.slice(2, 2 + size);
  const end = plain.length - (proof ? PROOF_SIZE : 0);
  const last = end - SIGNER_SIZE >= 2 + size ? plain.slice(end - SIGNER_SIZE, end) : [];
  return { text: new TextDecoder().decode(body), body, proof, signer: last.some(Boolean) ? last : null };
}

// Returns { text, body, proof, signer }, or null when the packet is for someone else. Both look the same from outside.
// One that's for us but also needs a day's key gives { daily }, for openDaily() in day-keys.js.
export function open(secretKey, packet) {
  if (packet.length !== PACKET_SIZE) return null;
  try {
    const head = packet.slice(0, KEM_SIZE);
    const secret = kem.decapsulate(head, secretKey);
    const plain = chacha20poly1305(secret, NONCE, head).decrypt(packet.subarray(KEM_SIZE));
    if (new DataView(plain.buffer, plain.byteOffset).getUint16(0) !== DAILY) return readBody(plain);
    return { daily: { day: plain[2], box: plain.slice(3), secret, head } };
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
