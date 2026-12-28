// Weekly Command Exercise: 3-stage cipher drill + local Service Record ranks.
// Every stage box is encrypted with ChaCha20-Poly1305 keyed from the stage answer,
// so the client never receives plaintext answers. Submitting to the public roster
// sends only a handle and a salted proof derived from the final stage answer.
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';

const enc = (s) => new TextEncoder().encode(s);
const NONCE = new Uint8Array(12);

export const cleanAnswer = (text) => String(text ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
export const cleanHandle = (text) => String(text ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').slice(0, 24);
export const validHandle = (h) => /^[A-Za-z0-9 _.-]{2,24}$/.test(h);

const stageCipher = (exId, idx, answer) =>
  chacha20poly1305(sha256(enc(`coldfreq-exercise-v1|${exId}|${idx}|${cleanAnswer(answer)}`)), NONCE);

export const sealStage = (exId, idx, answer, reward) =>
  bytesToHex(stageCipher(exId, idx, answer).encrypt(enc(reward)));

export function openStage(exId, idx, answer, box) {
  const norm = cleanAnswer(answer);
  if (!norm || typeof box !== 'string') return null;
  try {
    return new TextDecoder().decode(stageCipher(exId, idx, norm).decrypt(hexToBytes(box)));
  } catch {
    return null;
  }
}

// Derived from the final stage answer; kept private in exercises.json on the server.
export const clearKeyOf = (exId, finalAnswer) =>
  bytesToHex(sha256(enc(`coldfreq-clear-v1|${exId}|${cleanAnswer(finalAnswer)}`)));

export const rosterProof = (clearKey, handle) =>
  bytesToHex(sha256(enc(`coldfreq-roster-v1|${clearKey}|${cleanHandle(handle).toUpperCase()}`)));

export const RANKS = [
  { min: 0, title: 'AIRMAN', code: 'E-2' },
  { min: 1, title: 'SERGEANT', code: 'E-4' },
  { min: 3, title: 'TECH SGT', code: 'E-6' },
  { min: 6, title: 'FLIGHT OFFICER', code: 'O-2' },
  { min: 10, title: 'COMMAND POST', code: 'O-5' },
];

export function computeRank({ locks = 0, exercises = 0, bestStreak = 0 } = {}) {
  const points = locks + exercises * 3 + Math.floor(bestStreak / 2);
  let rank = RANKS[0];
  for (const r of RANKS) if (points >= r.min) rank = r;
  const next = RANKS.find((r) => r.min > points) ?? null;
  return { ...rank, points, next };
}
