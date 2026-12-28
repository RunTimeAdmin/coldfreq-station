// A call sign's seed as text people can write down. The seed fills 51 characters and a bit of the 52nd, whose last 4 bits are always 0.
// A recovery key adds two check characters, so a typo is caught instead of quietly making a different call sign.
import { sha256 } from '@noble/hashes/sha2.js';
import { SEED_SIZE, toBase32 } from './crypto.js';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const groups = (text) => text.match(/.{1,4}/g).join('-');
const check = (seed) => toBase32(sha256(Uint8Array.of(...new TextEncoder().encode('coldfreq-recovery-v1|'), ...seed)), 2);

export const seedText = (seed) => groups(toBase32(Uint8Array.of(...seed, 0), 52));
export const recoveryKey = (seed) => groups(toBase32(Uint8Array.of(...seed, 0), 52) + check(seed));

// Returns { seed, checked }, or null for a typo. Keys from before the check characters have 52, and get checked = false.
export function readRecoveryKey(text) {
  const s = String(text).toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  if (s.length !== 52 && s.length !== 54) return null;
  const out = [];
  let acc = 0, bits = 0;
  for (const ch of s.slice(0, 52)) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) return null;
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 255); acc &= (1 << bits) - 1; }
  }
  const seed = new Uint8Array(out.slice(0, SEED_SIZE));
  const checked = s.length === 54;
  if (acc !== 0 || (checked && s.slice(52) !== check(seed))) return null;
  return { seed, checked };
}
