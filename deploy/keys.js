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
  const res = await fetch(`http://127.0.0.1:${process.env.PORT || 5195}/api/keys`);
  if (!res.ok) throw new Error(`the station answered ${res.status}`);
  const list = Buffer.from(await res.arrayBuffer());
  for (let at = 0; at < list.length;) at += writeSync(1, list, at);
} else if (process.argv[2] === 'restore') {
  const list = readFileSync(0);
  if (!list.length || list.length % PUBLIC_KEY_SIZE) throw new Error('that is not a saved key list');
  const station = createStation(fileURLToPath(new URL('../data/station.db', import.meta.url)));
  let added = 0;
  // Never in place of a key that's there already, or a full list would drop some of what it just restored.
  for (let at = 0; at < list.length; at += PUBLIC_KEY_SIZE) if (station.register(list.subarray(at, at + PUBLIC_KEY_SIZE), false) === 204) added++;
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
