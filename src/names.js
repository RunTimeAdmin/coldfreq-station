// Vanity names: a nickname for a call sign, like NIGHTOWL. The station's table says which call sign a nickname stands for and nothing else.
// The page downloads the whole table, so the station never learns who anyone looked up.
import { ml_kem768_x25519 as kem } from '@noble/post-quantum/hybrid.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { PUBLIC_KEY_SIZE, callSign } from './crypto.js';

export const NAME_USD = 4.99;
export const NAME_MIN = 5; // shorter ones wait until their price is decided
export const NAME_MAX = 12;
export const NAMES_MAX = 1000; // shortcut: the page downloads the whole table (1.2 MB when full), split it into blocks like the key list before raising this
export const RECORD = NAME_MAX + PUBLIC_KEY_SIZE;
export const TAG_SIZE = 16;
export const TABLE_MAX = TAG_SIZE + NAMES_MAX * RECORD;
export const CHALLENGE_SIZE = 1120;
export const ORDER_HOURS = 24;
// Solana's incinerator. Nobody has the key to it.
export const BURN_ADDRESS = '1nc1nerator11111111111111111111111111111111';
const bytes = (text) => new TextEncoder().encode(text);

// Letters only, always shown in capitals, so 0 and O or 1 and I can't be mixed up. Returns null if it can't be a name.
export function cleanName(input) {
  const s = String(input).slice(0, 60).trim().toUpperCase();
  return new RegExp(`^[A-Z]{${NAME_MIN},${NAME_MAX}}$`).test(s) ? s : null;
}

// Names with the same skeleton look alike in some font or in lower case, so only the first one can be claimed.
export const skeleton = (name) => name.replace(/U/g, 'V').replace(/W/g, 'VV').replace(/RN/g, 'M').replace(/L/g, 'I').replace(/Q/g, 'O');

// The table travels as [tag 16] then [name, zeros up to NAME_MAX][public key] for each entry, sorted by name. The key goes along
// so the page can work out the call sign itself. The station can't give a name a call sign and send some other key with it.
export function packTable(entries) {
  const out = new Uint8Array(TAG_SIZE + entries.length * RECORD);
  entries.forEach(({ name, key }, i) => {
    out.set(bytes(name), TAG_SIZE + i * RECORD);
    out.set(key, TAG_SIZE + i * RECORD + NAME_MAX);
  });
  out.set(sha256(out.subarray(TAG_SIZE)).subarray(0, TAG_SIZE));
  return out;
}

// Returns { tag, byName, bySign }. The page sends the tag back, so a bad station could mark one page with a table nobody else gets,
// and know it again when it asks. Anything out of place is refused, not skipped, so there's nowhere to hide a mark.
// It can still add a name with a real-looking key, which shows up as one more name on that page.
export function readTable(data) {
  const refuse = () => { throw new Error('Not a table'); };
  if (data.length > TABLE_MAX || (data.length - TAG_SIZE) % RECORD) refuse();
  const byName = new Map(), bySign = new Map(), taken = new Set();
  let before = '';
  for (let at = TAG_SIZE; at < data.length; at += RECORD) {
    const raw = data.subarray(at, at + NAME_MAX);
    const name = cleanName(new TextDecoder().decode(raw).replace(/\0+$/, ''));
    const key = data.slice(at + NAME_MAX, at + RECORD);
    const sign = callSign(key);
    if (!name || raw.some((b, i) => b !== (name.charCodeAt(i) || 0)) || name <= before || taken.has(skeleton(name)) || bySign.has(sign)) refuse();
    before = name;
    taken.add(skeleton(name));
    byName.set(name, { name, sign, key });
    bySign.set(sign, { name, sign, key });
  }
  // Worked out here, since the one the station sent could be anything.
  return { tag: bytesToHex(sha256(data.subarray(TAG_SIZE)).subarray(0, TAG_SIZE)), byName, bySign };
}

// What pays for a name. It comes from the seed, so the recovery key is enough to claim a name that was paid for on another device.
// The station only gets its hash until the claim.
export const claimCode = (seed) => bytesToHex(hmac(sha256, seed, bytes('coldfreq-name-code-v1')));
export const codeHash = (code) => bytesToHex(sha256(bytes(code)));

// X-Wing keys can't sign, but only their owner can open something locked to them. The station locks a fresh secret to the key,
// and the owner answers with a MAC made from it. The secret never goes back, only the MAC, or a bad station could
// send the start of somebody's packet as a challenge and have the page unlock it.
export const makeChallenge = (key) => {
  const { cipherText, sharedSecret } = kem.encapsulate(key);
  return { challenge: cipherText, secret: sharedSecret };
};
export const claimMac = (secret, name, sign, code) => bytesToHex(hmac(sha256, secret, bytes(`coldfreq-name-claim-v1|${name}|${sign}|${codeHash(code)}`)));
export const answerChallenge = (secretKey, challenge, name, sign, code) => claimMac(kem.decapsulate(challenge, secretKey), name, sign, code);

// Token amounts are whole numbers of millionths, which fit in a normal number: the whole supply is 10^15.
export const formatAmount = (units) => `${Math.floor(units / 1e6)}.${String(units % 1e6).padStart(6, '0')}`;
