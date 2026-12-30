// Looks after vanity names. Safe to run while the station is up.
//   node deploy/names.js list
//   node deploy/names.js remove NAME       nobody can claim it again. The page drops it within about ten minutes.
//   node deploy/names.js save > FILE       the table, names that were removed, and codes for names paid for but not claimed
//   node deploy/names.js restore < FILE    adds what's missing
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createNames } from '../names.js';
import { normalizeCallSign } from '../src/crypto.js';
import { cleanName } from '../src/names.js';

const [job, arg] = process.argv.slice(2);
if (!['list', 'remove', 'save', 'restore'].includes(job)) throw new Error('usage: names.js list|remove NAME|save|restore');
const names = createNames(process.env.NAMES_DB || fileURLToPath(new URL('../data/names.db', import.meta.url)));
if (job === 'list') for (const { name, sign } of names.all()) console.log(name.padEnd(12), sign);
if (job === 'save') console.log(JSON.stringify({ names: names.all(), retired: names.retired(), paid: names.paid() }, null, 1));
if (job === 'remove') {
  const name = cleanName(arg ?? '');
  if (!name) throw new Error('that is not a name');
  console.log(names.remove(name) ? `removed ${name}` : `${name} isn't in the table`);
}
if (job === 'restore') {
  const saved = JSON.parse(readFileSync(0, 'utf8'));
  const good = (saved.names ?? []).filter(({ name, sign }) => cleanName(name) === name && normalizeCallSign(sign) === sign);
  if (good.length !== saved.names?.length || !(saved.retired ?? []).every((n) => cleanName(n) === n) || !(saved.paid ?? []).every((x) => /^[0-9a-f]{64}$/.test(x))) throw new Error('that is not a saved name table');
  console.log(`added ${names.restore(good, saved.retired, saved.paid)} of ${good.length}`);
}
names.close();
