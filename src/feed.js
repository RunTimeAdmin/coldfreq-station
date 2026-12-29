// What the station sends for each slot: [slot u32][how many u8][packets]
// The first packet is the one the voice reads. The station can change how many it airs without breaking
// installed extensions, as long as it stays within PER_SLOT_MAX.
import { PACKET_SIZE } from './crypto.js';

export const FEED_MAX = 3e6; // bytes. Enough headroom for 100 slots at 10 x 2,138-byte packets.
export const PER_SLOT_MAX = 10;
const HEAD = 5;
export const slotSize = (count) => HEAD + count * PACKET_SIZE;

export function packSlot(slot, packets) {
  const out = new Uint8Array(slotSize(packets.length));
  new DataView(out.buffer).setUint32(0, slot);
  out[4] = packets.length;
  packets.forEach((packet, i) => out.set(packet, HEAD + i * PACKET_SIZE));
  return out;
}

// Returns [{ slot, packets }]. Throws on anything that doesn't add up.
export function readFeed(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  const slots = [];
  for (let at = 0; at < data.length;) {
    const count = data[at + 4];
    if (!(count >= 1 && count <= PER_SLOT_MAX) || at + slotSize(count) > data.length) throw new Error('bad feed');
    slots.push({
      slot: view.getUint32(at),
      packets: Array.from({ length: count }, (_, i) => data.slice(at + HEAD + i * PACKET_SIZE, at + HEAD + (i + 1) * PACKET_SIZE)),
    });
    at += slotSize(count);
  }
  return slots;
}

// Reads a reply, giving up if it's bigger than it should be.
export async function readBytes(res, max) {
  const parts = [];
  let size = 0;
  for (const reader = res.body.getReader(); ;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { reader.cancel(); throw new Error('too big'); }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
}
