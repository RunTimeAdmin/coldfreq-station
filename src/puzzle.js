// The daily lock: five digits, none repeated. Clues are codes that failed, as [code, in place, misplaced].
// Anyone can work the answer out from the clues, and a script can do it at once. The box only keeps the note
// from being read in the page's data, so never put anything secret in one.
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';

export const RINGS = 5;
const CODE = /^\d{5}$/;
export const repeats = (code) => new Set(code).size < RINGS;

export function report(guess, code) {
  let place = 0, misplaced = 0;
  for (let i = 0; i < RINGS; i++) {
    if (guess[i] === code[i]) place++;
    else if (code.includes(guess[i])) misplaced++;
  }
  return [place, misplaced];
}

export const fits = (code, clues) => !repeats(code) && clues.every(([guess, place, misplaced]) => {
  const got = report(guess, code);
  return got[0] === place && got[1] === misplaced;
});

export function solutions(clues) {
  const all = [];
  for (let i = 0; i < 100000; i++) {
    const code = String(i).padStart(RINGS, '0');
    if (fits(code, clues)) all.push(code);
  }
  return all;
}

// The clues are part of the key, so no two puzzles share one and the nonce can be fixed.
const cipher = (code, clues) => chacha20poly1305(sha256(new TextEncoder().encode(`numbers-station puzzle v1|${code}|${JSON.stringify(clues)}`)), new Uint8Array(12));
export const sealNote = (code, clues, note) => bytesToHex(cipher(code, clues).encrypt(new TextEncoder().encode(note)));
export function openNote(code, { clues, box }) {
  try { return new TextDecoder().decode(cipher(code, clues).decrypt(hexToBytes(box))); } catch { return null; }
}

// Checks what the station sent. Returns a puzzle with only the parts we know, or null.
export function readPuzzle(data) {
  const count = (n) => Number.isInteger(n) && n >= 0 && n <= RINGS;
  const good = Number.isSafeInteger(data?.n) && data.n > 0
    && typeof data.box === 'string' && /^([0-9a-f]{2}){16,600}$/.test(data.box)
    && Array.isArray(data.clues) && data.clues.length > 0 && data.clues.length <= 10
    && data.clues.every((x) => Array.isArray(x) && x.length === 3 && typeof x[0] === 'string' && CODE.test(x[0]) && !repeats(x[0]) && count(x[1]) && count(x[2]));
  if (!good) return null;
  const { n, clues, box, of, ok } = data;
  return { n, clues, box, ...(Number.isSafeInteger(of) && of >= n && { of, ok: ok === true }) };
}
