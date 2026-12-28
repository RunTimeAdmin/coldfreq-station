// Hashcash for POST /api/send. It makes flooding cost a little more, but the limits per network do most of the work.
// The stamp covers the packet and a 5-minute epoch, so it can't be made ahead of time.
import { sha256 } from '@noble/hashes/sha2.js';

export const DEFAULT_POW_BITS = 15; // ~32,768 hashes (~60-150 ms in browser)
export const POW_BITS_MAX = 20; // a few seconds. The page won't do more, whatever a station asks for.
export const POW_EPOCH_MS = 5 * 60_000;
export const powEpochAt = (ms = Date.now()) => Math.floor(ms / POW_EPOCH_MS);

function hasZeroBits(hash, bits) {
  let rem = bits;
  for (let i = 0; i < hash.length && rem > 0; i++) {
    if (rem >= 8) {
      if (hash[i] !== 0) return false;
      rem -= 8;
    } else {
      const mask = 0xff << (8 - rem);
      return (hash[i] & mask) === 0;
    }
  }
  return true;
}

function makeBuf(packet, epoch) {
  const buf = new Uint8Array(40); // [packet hash 32][epoch u32][nonce u32]
  buf.set(sha256(packet));
  new DataView(buf.buffer).setUint32(32, epoch >>> 0);
  return { buf, nonceOffset: 36 };
}

export function solvePow(packet, bits = DEFAULT_POW_BITS, { epoch = powEpochAt() } = {}) {
  if (bits <= 0) return '00000000';
  const { buf, nonceOffset } = makeBuf(packet, epoch);
  const view = new DataView(buf.buffer);
  for (let nonce = 0; nonce <= 0xffffffff; nonce++) {
    view.setUint32(nonceOffset, nonce);
    if (hasZeroBits(sha256(buf), bits)) {
      return nonce.toString(16).padStart(8, '0');
    }
  }
  throw new Error('pow exhausted');
}

export function verifyPow(packet, nonceHex, bits = DEFAULT_POW_BITS, { nowMs = Date.now() } = {}) {
  if (bits <= 0) return true;
  if (typeof nonceHex !== 'string' || !/^[0-9a-f]{8}$/i.test(nonceHex)) return false;
  const nonce = parseInt(nonceHex, 16) >>> 0;
  const cur = powEpochAt(nowMs);
  for (const epoch of [cur, cur - 1]) {
    const { buf, nonceOffset } = makeBuf(packet, epoch);
    new DataView(buf.buffer).setUint32(nonceOffset, nonce);
    if (hasZeroBits(sha256(buf), bits)) return true;
  }
  return false;
}
