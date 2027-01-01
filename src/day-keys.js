// Daily keys. A freq can be locked to someone's permanent key and to their key for one day. The day's key is deleted
// DAYS_KEPT days after that day ends, and then a recording can't be opened any more, even with the permanent key.
//
// The day's key is X25519 and uses the one-time X25519 key that every X-Wing ciphertext already carries, so the packet doesn't grow
// and looks like any other. Someone would need the permanent key and a quantum computer to do without it.
//
// The packet has two layers. The permanent key opens the outer one, which only says "for you, on this day".
// The text is in the inner one. Packets for other people fail at the outer layer, so checking them takes no longer than before.
import { ml_kem768_x25519 as kem } from '@noble/post-quantum/hybrid.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { DAILY, KEM_SIZE, NONCE, PACKET_SIZE, TEXT_MAX, packBody, readBody, seal } from './crypto.js';

export const DAILY_TEXT_MAX = TEXT_MAX - 3 - 16; // the inner layer's day and tag
export const DAYS_KEPT = 2; // a freq can wait in the queue, and then it's on the station for 24 hours
const DAY = 86400_000;
const label = (text) => new TextEncoder().encode(text);
export const dayAt = (ms) => Math.floor(ms / DAY);

// Each day's state makes that day's key and the next day's state. It can't be run backwards, so deleting an old state deletes its key.
// It starts from a random number and never from the recovery key, or the recovery key would open everything again.
export const startDays = (day) => ({ day, state: crypto.getRandomValues(new Uint8Array(32)) });
const nextState = (state) => hmac(sha256, state, label('coldfreq-day-next-v1'));
const secretOf = (state) => hmac(sha256, state, label('coldfreq-day-key-v1'));

// Moves the oldest day we can still open up to DAYS_KEPT days ago. Gives back the same object if there's nothing to do.
export function moveDays(days, today) {
  let { day, state } = days;
  for (; day < today - DAYS_KEPT; day++) state = nextState(state);
  return day === days.day ? days : { day, state };
}

// Our key for a day, or null if that day is gone.
export function dayKey({ day, state }, wanted) {
  if (wanted < day) return null;
  for (; day < wanted; day++) state = nextState(state);
  const secret = secretOf(state);
  return { secret, publicKey: x25519.getPublicKey(secret) };
}

// How they're kept in the vault. A backup file leaves them out, or a stolen one would open everything sent after it was saved.
export const packDays = ({ day, state }) => ({ day, state: Array.from(state, (b) => b.toString(16).padStart(2, '0')).join('') });
export function readDays(saved) {
  if (!Number.isSafeInteger(saved?.day) || saved.day < 0 || saved.day > 1e5 || !/^[0-9a-f]{64}$/.test(saved.state)) return null;
  return { day: saved.day, state: Uint8Array.from(saved.state.match(/../g), (h) => parseInt(h, 16)) };
}

// What the inner layer is locked with. secret is the packet's own, and shared comes from the day's key.
const innerKey = (secret, shared, dayKey, head) =>
  hmac.create(sha256, secret).update(label('coldfreq-daily-v1')).update(shared).update(dayKey).update(head).digest();

// ---- handing out the public halves

// A page hands over this many days at once, today's first. One at a time would show everyone which days somebody was here.
export const DAYS_AHEAD = 30;
export const DAY_KEYS_SIZE = DAYS_AHEAD * 32;
export const DAY_POST_SIZE = 32 + 32 + 4 + DAY_KEYS_SIZE; // [the challenge's hash][proof][first day u32][keys]
export const DAY_RECORD = 16 + 32;
export const dayId = (publicKey) => sha256(publicKey).slice(0, 16);

export function publicDays(days, first) {
  const keys = new Uint8Array(DAY_KEYS_SIZE);
  for (let i = 0; i < DAYS_AHEAD; i++) keys.set(dayKey(days, first + i).publicKey, i * 32);
  return keys;
}

// Proves they came from the call sign's owner, or anyone could put a key of their own there and make its freqs unreadable.
// It works like claiming a name, see makeChallenge() in names.js. secret is what the station locked to the permanent key.
export const daysProof = (secret, sign, first, keys) => hmac(sha256, secret, label(`coldfreq-days-v1|${sign}|${first}|${bytesToHex(sha256(keys))}`));

export function packDayPost(challenge, secretKey, sign, first, keys) {
  const out = new Uint8Array(DAY_POST_SIZE);
  out.set(sha256(challenge));
  out.set(daysProof(kem.decapsulate(challenge, secretKey), sign, first, keys), 32);
  new DataView(out.buffer).setUint32(64, first);
  out.set(keys, 68);
  return out;
}
export const readDayPost = (body) => ({ id: bytesToHex(body.subarray(0, 32)), proof: body.subarray(32, 64), first: new DataView(body.buffer, body.byteOffset).getUint32(64), keys: body.subarray(68) });

// What senders download: [tag 16][day u32], then [dayId][that day's key] for everyone who has one, sorted by dayId.
// Everybody gets all of it, so the station isn't told who anyone is writing to.
export function packDayTable(day, entries) {
  const out = new Uint8Array(20 + entries.length * DAY_RECORD);
  new DataView(out.buffer).setUint32(16, day);
  entries.forEach(({ who, key }, i) => {
    out.set(who, 20 + i * DAY_RECORD);
    out.set(key, 36 + i * DAY_RECORD);
  });
  out.set(sha256(out.subarray(16)).subarray(0, 16));
  return out;
}

// Strict for the same reason as readTable() in names.js. An empty table has no tag, since its day would be a free place for a mark.
// A station can still add a person who doesn't exist, and nobody could tell.
export const DAY_TABLE_MAX = 20 + 50_000 * DAY_RECORD;
export function readDayTable(data) {
  if (data.length < 20 || data.length > DAY_TABLE_MAX || (data.length - 20) % DAY_RECORD) throw new Error('Not a table');
  const keys = new Map();
  let before = '';
  for (let at = 20; at < data.length; at += DAY_RECORD) {
    const who = bytesToHex(data.subarray(at, at + 16));
    if (who <= before) throw new Error('Not a table');
    before = who;
    keys.set(who, data.slice(at + 16, at + DAY_RECORD));
  }
  return { tag: !keys.size ? '' : bytesToHex(sha256(data.subarray(16)).subarray(0, 16)), day: new DataView(data.buffer, data.byteOffset).getUint32(16), keys };
}

// ---- locking and opening

// Locks a freq for whoever has key, or to a key nobody has if there's no key, so the station still gets a packet.
// had says they've had a daily key before. If theirs is missing now, the station may be hiding it, so that one goes to nobody as well.
// It does the same work whatever happens, or the station could leave somebody's key out and tell from the time whether we wrote to them.
// Returns { packet, daily, refused }, where refused is why nobody can open it: 'unlisted', 'no day key' or null.
export function lockTo(key, had, table, text, makeProof, sign) {
  const spare = kem.keygen().publicKey;
  const spareDay = x25519.getPublicKey(crypto.getRandomValues(new Uint8Array(32)));
  const found = table.keys.get(bytesToHex(dayId(key ?? spare)));
  const tryKey = (dayKey) => x25519.getSharedSecret(crypto.getRandomValues(new Uint8Array(32)), dayKey);
  let works = true;
  try { tryKey(found ?? spareDay); } catch { works = false; tryKey(spareDay); } // a bad key is refused before the slow part, so do that anyway
  const refused = !key ? 'unlisted' : (found ? !works : had) ? 'no day key' : null;
  const to = refused ? spare : key;
  const daily = Boolean(found && !refused);
  const rest = [text, makeProof, sign && ((body) => sign(to, body))];
  const withDay = sealDaily(daily ? to : spare, daily ? found : spareDay, table.day, ...(daily ? rest : ['']));
  const without = seal(daily ? spare : to, ...(daily ? [''] : rest));
  return { packet: daily ? withDay : without, daily, refused };
}

// Throws if the day's key is one that would make the secret guessable.
export function sealDaily(publicKey, dayKey, day, text, makeProof, makeSigner) {
  const plain = packBody(DAILY_TEXT_MAX, text, makeProof, makeSigner);
  const random = crypto.getRandomValues(new Uint8Array(64)); // the ML-KEM half, then the one-time X25519 key
  const { cipherText: head, sharedSecret } = kem.encapsulate(publicKey, random);
  const key = innerKey(sharedSecret, x25519.getSharedSecret(random.subarray(32), dayKey), dayKey, head);
  const outer = new Uint8Array(PACKET_SIZE - KEM_SIZE - 16);
  new DataView(outer.buffer).setUint16(0, DAILY);
  outer[2] = day & 255;
  outer.set(chacha20poly1305(key, NONCE, head).encrypt(plain), 3);
  const packet = new Uint8Array(PACKET_SIZE);
  packet.set(head);
  packet.set(chacha20poly1305(sharedSecret, NONCE, head).encrypt(outer), KEM_SIZE);
  return packet;
}

// Finishes what open() in crypto.js started. Gives the same as it does, or null if we don't have that day's key.
// A packet has only the last byte of its day, so it's the first such day we still have. That needs no clock, so a wrong one loses nothing.
export function openDaily({ day, box, secret, head }, days) {
  try {
    const ours = dayKey(days, days.day + ((day - days.day) & 255));
    const shared = x25519.getSharedSecret(ours.secret, head.subarray(-32));
    return readBody(chacha20poly1305(innerKey(secret, shared, ours.publicKey, head), NONCE, head).decrypt(box));
  } catch {
    return null;
  }
}
