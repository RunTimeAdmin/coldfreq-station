// What the station sends for each slot: [slot u32][how many u8][packets]
// The first packet is the one the voice reads. The station can change how many it airs without breaking
// installed extensions, as long as it stays within PER_SLOT_MAX.
import { PACKET_SIZE } from './crypto.js';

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
