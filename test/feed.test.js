import test from 'node:test';
import assert from 'node:assert/strict';
import { PACKET_SIZE } from '../src/crypto.js';
import { PER_SLOT_MAX, packSlot, readFeed } from '../src/feed.js';

const packets = (n) => Array.from({ length: n }, (_, i) => new Uint8Array(PACKET_SIZE).fill(i + 1));

test('a feed comes back as it went in, whatever number each slot holds', () => {
  const feed = new Uint8Array(Buffer.concat([packSlot(7, packets(1)), packSlot(8, packets(5)), packSlot(4294967295, packets(PER_SLOT_MAX))]));
  assert.deepEqual(readFeed(feed), [{ slot: 7, packets: packets(1) }, { slot: 8, packets: packets(5) }, { slot: 4294967295, packets: packets(PER_SLOT_MAX) }]);
  assert.deepEqual(readFeed(new Uint8Array()), []);
});

test('a damaged feed is refused', () => {
  const good = packSlot(7, packets(2));
  for (const bad of [good.slice(0, -1), good.slice(0, 3), good.slice(0, 5), Uint8Array.of(...good, 0), packSlot(7, []), packSlot(7, packets(PER_SLOT_MAX + 1))]) assert.throws(() => readFeed(bad));
});
