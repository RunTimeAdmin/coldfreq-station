// Saves and restores the list of public keys. Nothing else is worth keeping, and a copy of the queue
// would show which broadcasts were real.
//   node deploy/keys.js save > FILE       asks the running station
//   node deploy/keys.js restore < FILE    adds to its database, with the station stopped
//   node deploy/keys.js remove CALLSIGN   takes one off, with the station stopped. It comes back if its owner unlocks again.
import { readFileSync, writeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createStation } from '../server.js';
import { PUBLIC_KEY_SIZE, normalizeCallSign } from '../src/crypto.js';

if (process.argv[2] === 'save') {
  const get = async (path) => {
    const res = await fetch(`http://127.0.0.1:${process.env.PORT || 5195}${path}`);
    if (!res.ok) throw new Error(`the station answered ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  };
  const parts = [];
  const blocks = (await get('/api/keys/index')).length / 16;
  for (let i = 0; i < blocks; i++) parts.push(await get(`/api/keys?block=${i}`));
  const list = Buffer.concat(parts);
  for (let at = 0; at < list.length;) at += writeSync(1, list, at);
} else if (process.argv[2] === 'restore') {
  const list = readFileSync(0);
  if (!list.length || list.length % PUBLIC_KEY_SIZE) throw new Error('that is not a saved key list');
  const station = createStation(fileURLToPath(new URL('../data/station.db', import.meta.url)));
  const keys = Array.from({ length: list.length / PUBLIC_KEY_SIZE }, (_, i) => list.subarray(i * PUBLIC_KEY_SIZE, (i + 1) * PUBLIC_KEY_SIZE));
  const added = station.restore(keys);
  station.close();
  console.log(`${added} of ${list.length / PUBLIC_KEY_SIZE} keys are in the list`);
} else if (process.argv[2] === 'remove') {
  const sign = normalizeCallSign(process.argv[3] ?? '');
  if (!sign) throw new Error('that is not a call sign');
  const station = createStation(fileURLToPath(new URL('../data/station.db', import.meta.url)));
  console.log(station.dropKey(sign) ? `removed ${sign}` : `${sign} isn't on the list`);
  station.close();
} else {
  throw new Error('usage: keys.js save|restore|remove CALLSIGN');
}
