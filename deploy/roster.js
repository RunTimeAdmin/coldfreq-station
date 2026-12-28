// Shows or removes names on the public roster. Run it inside the station's container, or in this folder.
//   node deploy/roster.js list EX-01
//   node deploy/roster.js remove EX-01 "WATCH-07"
import { fileURLToPath } from 'node:url';
import { createStation } from '../server.js';

const [job, ex, handle] = process.argv.slice(2);
if (!ex || (job !== 'list' && !(job === 'remove' && handle))) throw new Error('usage: roster.js list EXERCISE | remove EXERCISE NAME');
const station = createStation(fileURLToPath(new URL('../data/station.db', import.meta.url)));
if (job === 'remove') console.log(station.dropRoster(ex, handle) ? `removed ${handle}` : `${handle} isn't on it`);
else for (const { handle: name, at } of station.roster(ex)) console.log(new Date(at).toISOString(), name);
station.close();
