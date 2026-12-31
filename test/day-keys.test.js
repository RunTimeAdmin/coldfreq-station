import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/crypto.js';
import { createServer, createStation } from '../server.js';
import { DAILY_TEXT_MAX, DAYS_AHEAD, DAYS_KEPT, DAY_RECORD, dayAt, dayId, dayKey, moveDays, openDaily, packDayPost, packDays, publicDays, readDays, sealDaily, startDays } from '../src/day-keys.js';
import { makeChallenge } from '../src/names.js';
import { makeBackup, openBackup } from '../src/backup.js';
import { packSlot } from '../src/feed.js';
import { seedText } from '../src/recovery.js';
import { closeVault, newLock, openVault } from '../src/vault.js';
import { openPage } from './fake-page.js';

const realFetch = fetch; // openPage() puts a stand-in there
const PASS = 'four random words here';
const lock = await newLock(PASS);
const DAY = 20_000;
const me = c.keysFromSeed(c.newSeed());
const start = startDays(DAY);
const pub = (day, days = start) => dayKey(days, day).publicKey;
const read = (packet, mine = start) => openDaily(c.open(me.secretKey, packet).daily, mine);
const until = async (done) => { for (let i = 0; !done(); i++) { assert.ok(i < 400, 'took too long'); await new Promise((r) => setTimeout(r, 20)); } };

test('a freq locked with a daily key opens, and is the size of any other', () => {
  for (const day of [DAY, DAY + 1, DAY + 255]) {
    const packet = sealDaily(me.publicKey, pub(day), day, 'meet at noon 🚢');
    assert.equal(packet.length, c.PACKET_SIZE);
    assert.equal(read(packet).text, 'meet at noon 🚢');
  }
  const longest = 'x'.repeat(DAILY_TEXT_MAX);
  assert.equal(read(sealDaily(me.publicKey, pub(DAY), DAY, longest)).text, longest);
  assert.throws(() => sealDaily(me.publicKey, pub(DAY), DAY, `${longest}x`), /too long/);
});

test('proofs and signatures travel inside', () => {
  const proof = new Uint8Array(c.PROOF_SIZE).fill(7), signer = new Uint8Array(c.SIGNER_SIZE).fill(9);
  const got = read(sealDaily(me.publicKey, pub(DAY), DAY, 'hi', () => proof, () => signer));
  assert.deepEqual([got.text, got.proof, got.signer], ['hi', proof, signer]);
});

test('it takes both keys', () => {
  const packet = sealDaily(me.publicKey, pub(DAY), DAY, 'secret');
  const outer = c.open(me.secretKey, packet);
  assert.equal(outer.text, undefined);
  assert.ok(!Buffer.from(outer.daily.box).includes('secret'));
  assert.equal(read(packet, null), null, 'the permanent key alone');
  assert.equal(read(packet, startDays(DAY)), null, "someone else's daily key");
  assert.equal(c.open(c.keysFromSeed(c.newSeed()).secretKey, packet), null, 'the daily key without the permanent one');
  packet[c.PACKET_SIZE - 1] ^= 1;
  assert.equal(c.open(me.secretKey, packet), null);
});

test('a useless daily key from a bad station is refused, not used', () => {
  for (const bad of [new Uint8Array(32), Uint8Array.of(1, ...new Uint8Array(31))]) assert.throws(() => sealDaily(me.publicKey, bad, DAY, 'secret'));
});

test('old days go, and the days that are left stay the same', () => {
  assert.equal(moveDays(start, DAY + DAYS_KEPT), start, 'nothing is deleted while a freq from that day can still be on air');
  const later = moveDays(start, DAY + DAYS_KEPT + 1);
  assert.equal(later.day, DAY + 1);
  assert.notDeepEqual(later.state, start.state);
  assert.equal(dayKey(later, DAY), null);
  assert.deepEqual(dayKey(later, DAY + 1), dayKey(start, DAY + 1));
  assert.equal(read(sealDaily(me.publicKey, pub(DAY), DAY, 'gone'), later), null);
  assert.equal(read(sealDaily(me.publicKey, pub(DAY + 1), DAY + 1, 'still here'), later).text, 'still here');
  assert.equal(moveDays(later, DAY), later, 'a clock that goes back brings nothing back');
});

test('they survive the vault, and a damaged one starts over', () => {
  assert.deepEqual(readDays(JSON.parse(JSON.stringify(packDays(start)))), start);
  for (const bad of [undefined, null, {}, { day: -1, state: 'ab'.repeat(32) }, { day: 1e9, state: 'ab'.repeat(32) }, { day: 5, state: 'zz'.repeat(32) }, { day: 5 }]) assert.equal(readDays(bad), null);
});

test('a backup file leaves them out', async () => {
  const data = { seed: seedText(c.newSeed()), inbox: [], erased: [], contacts: [], days: packDays(start) };
  const file = makeBackup(lock, data);
  assert.equal((await openVault(PASS, JSON.parse(file))).data.days, undefined);
  assert.equal((await openBackup(PASS, file)).data.days, undefined);
});

test('the page opens both kinds, says when it cannot, and saves its days', async () => {
  const seed = c.newSeed(), own = c.keysFromSeed(seed), today = dayAt(Date.now());
  const days = startDays(today - 9); // away for a while
  const at = (day) => pub(day, days);
  const slot = Math.floor(Date.now() / 30_000) - 20;
  const packets = [
    c.seal(own.publicKey, 'the old kind'),
    sealDaily(own.publicKey, at(today), today, 'the new kind'),
    sealDaily(own.publicKey, pub(today, startDays(today)), today, 'for another browser'),
    c.decoy(),
  ];
  const storage = new Map([['ns-vault', JSON.stringify(closeVault(lock, { seed: seedText(seed), inbox: [], erased: [], contacts: [], days: packDays(days) }))]]);
  const station = ({ path, since }) => (path !== '/api/broadcasts' ? { status: 204 } : { body: since < slot ? packSlot(slot, packets) : new Uint8Array(0) });
  const page = await openPage(storage, station);
  page.$('unlock-pass').value = PASS;
  await page.$('unlock').submit();
  await until(() => page.$('inbox').children.length === 3);
  const text = page.$('inbox').textContent;
  assert.match(text, /the old kind/);
  assert.match(text, /the new kind/);
  assert.match(text, /can't open/);
  assert.match(text, /Not opened/);
  assert.doesNotMatch(text, /for another browser/);
  await until(() => page.$('inbox').children.length === 3);
  page.close();
  const saved = (await openVault(PASS, JSON.parse(storage.get('ns-vault')))).data;
  assert.equal(saved.days.day, today - DAYS_KEPT, 'days that are over are gone from the vault');
  assert.deepEqual(readDays(saved.days), moveDays(days, today));
  assert.equal(saved.inbox.length, 3);
});

test('a wrong clock loses nothing', async () => {
  const seed = c.newSeed(), own = c.keysFromSeed(seed), today = dayAt(Date.now()), days = startDays(today - 2);
  const slot = Math.floor(Date.now() / 30_000) - 5;
  const packet = sealDaily(own.publicKey, pub(today, days), today, 'still opens');
  const vault = () => new Map([['ns-vault', JSON.stringify(closeVault(lock, { seed: seedText(seed), inbox: [], erased: [], contacts: [], days: packDays(days) }))]]);
  const saved = async (storage) => (await openVault(PASS, JSON.parse(storage.get('ns-vault')))).data.days.day;
  const unlock = async (storage, station) => {
    const page = await openPage(storage, station);
    page.$('unlock-pass').value = PASS;
    await page.$('unlock').submit();
    return page;
  };
  const real = Date.now;
  try {
    // Our clock is ten days fast and the station can't be reached, so nothing may be deleted.
    Date.now = () => real() + 10 * 86400_000;
    let storage = vault();
    let page = await unlock(storage, () => ({ status: 503 }));
    await new Promise((r) => setTimeout(r, 300));
    page.close();
    assert.equal(await saved(storage), today - 2);
    // Our clock is three days slow.
    Date.now = () => real() - 3 * 86400_000;
    storage = vault();
    page = await unlock(storage, ({ path, since }) => (path !== '/api/broadcasts' ? { status: 204 } : { time: real(), body: since < slot ? packSlot(slot, [packet]) : new Uint8Array(0) }));
    await until(() => page.$('inbox').children.length === 1);
    page.close();
    assert.match(page.$('inbox').textContent, /still opens/);
  } finally { Date.now = real; }
});

test('a vault from before daily keys gets its own', async () => {
  const storage = new Map([['ns-vault', JSON.stringify(closeVault(lock, { seed: seedText(c.newSeed()), inbox: [], erased: [], contacts: [] }))]]);
  const page = await openPage(storage, ({ path }) => (path === '/api/broadcasts' ? { body: new Uint8Array(0) } : { status: 204 }));
  page.$('unlock-pass').value = PASS;
  await page.$('unlock').submit();
  const saved = async () => readDays((await openVault(PASS, JSON.parse(storage.get('ns-vault')))).data.days);
  for (let i = 0; !await saved(); i++) assert.ok(i < 40, 'took too long');
  page.close();
});

// ---- handing them out

const person = () => { const keys = c.keysFromSeed(c.newSeed()); return { ...keys, sign: c.callSign(keys.publicKey) }; };
const inTable = (table, who) => {
  for (let at = 20; at < table.length; at += DAY_RECORD) if (Buffer.from(dayId(who.publicKey)).equals(table.subarray(at, at + 16))) return Buffer.from(table.subarray(at + 16, at + DAY_RECORD));
  return null;
};
async function online(t, options) {
  const file = options?.keysMax ? join(mkdtempSync(join(tmpdir(), 'days-')), 's.db') : ':memory:';
  const station = createStation(file, () => false, options?.keysMax);
  const server = createServer(station, options).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); station.close(); });
  const at = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, headers = { Origin: at }) => realFetch(at + path, { method: 'POST', body, headers });
  const ask = async (who) => new Uint8Array(await (await post('/api/days/challenge', who.publicKey)).arrayBuffer());
  const table = async () => Buffer.from(await (await realFetch(`${at}/api/days`)).arrayBuffer());
  return { file, station, at, post, ask, table };
}

test('only the owner of a call sign can hand out daily keys for it', async (t) => {
  const { station, post, ask, table } = await online(t);
  const [ann, eve, bob] = [person(), person(), person()];
  station.register(ann.publicKey);
  station.register(eve.publicKey);
  const today = dayAt(Date.now()), keys = publicDays(startDays(today), today);
  const send = async (body) => (await post('/api/days', body)).status;
  assert.equal((await post('/api/days/challenge', bob.publicKey)).status, 404, "Bob isn't listed");
  assert.equal(await send(packDayPost(await ask(ann), eve.secretKey, ann.sign, today, keys)), 403, "Eve doesn't have Ann's key");
  assert.equal(await send(packDayPost(await ask(eve), eve.secretKey, ann.sign, today, keys)), 403, "Eve's own challenge doesn't work for Ann");
  for (const place of [0, 32, 67, 68, 1027]) {
    const body = packDayPost(await ask(ann), ann.secretKey, ann.sign, today, keys);
    body[place] ^= 1;
    assert.equal(await send(body), 403, `changed on the way, byte ${place}`);
  }
  assert.equal(await send(new Uint8Array(100)), 400);
  assert.deepEqual(station.daysAt(today), []);
  const good = packDayPost(await ask(ann), ann.secretKey, ann.sign, today, keys);
  assert.equal((await post('/api/days', good, { Origin: 'https://evil.example' })).status, 403);
  assert.equal(await send(good), 204);
  assert.equal(await send(good), 403, 'a challenge works once');
  assert.deepEqual(inTable(await table(), ann), Buffer.from(keys.subarray(0, 32)));
  assert.equal(inTable(await table(), eve), null);
});

test('daily keys that arrive together are saved in one write, and one failure does not stop the next', async (t) => {
  const { station, post, ask } = await online(t, { share: 100 });
  const people = Array.from({ length: 8 }, person), today = dayAt(Date.now());
  station.registerAll(people.map((x) => x.publicKey));
  const { setDays } = station;
  let writes = 0;
  station.setDays = function (all) { writes++; return setDays.call(this, all); };
  const days = people.map(() => startDays(today));
  const body = async (i) => packDayPost(await ask(people[i]), people[i].secretKey, people[i].sign, today, publicDays(days[i], today));
  const bodies = await Promise.all(people.map((_, i) => body(i)));
  assert.deepEqual(await Promise.all(bodies.map(async (x) => (await post('/api/days', x)).status)), people.map(() => 204));
  assert.ok(writes < 8, `${writes} writes for 8 people`);
  assert.equal(station.daysAt(today).length, 8);
  for (const { who, key } of station.daysAt(today)) {
    const i = people.findIndex((x) => Buffer.from(dayId(x.publicKey)).equals(Buffer.from(who)));
    assert.deepEqual(Buffer.from(key), Buffer.from(pub(today, days[i])), 'nobody got another person\'s keys');
  }
  station.setDays = () => { throw new Error('disk full'); };
  assert.equal((await post('/api/days', await body(0))).status, 500);
  station.setDays = setDays;
  assert.equal((await post('/api/days', await body(0))).status, 204);
});

test('days that are far off are refused, and midnight on the way is not', async (t) => {
  const { station, post, ask } = await online(t);
  const ann = person(), today = dayAt(Date.now()), days = startDays(today - 5);
  station.register(ann.publicKey);
  for (const [first, status] of [[today - 2, 400], [today + 2, 400], [today - 1, 204], [today + 1, 204]]) {
    assert.equal((await post('/api/days', packDayPost(await ask(ann), ann.secretKey, ann.sign, first, publicDays(days, first)))).status, status, String(first - today));
  }
});

test('the table has one day only, the last browser wins, and it can be asked for changes', async (t) => {
  const { station, at, table } = await online(t);
  const today = dayAt(Date.now()), people = Array.from({ length: 5 }, person), days = people.map(() => startDays(today));
  station.registerAll(people.map((x) => x.publicKey));
  people.forEach((x, i) => assert.deepEqual(station.setDays([{ sign: x.sign, first: today, keys: publicDays(days[i], today) }]), [204]));
  const got = await table();
  assert.equal(got.length, 20 + 5 * DAY_RECORD);
  assert.equal(got.readUInt32BE(16), today);
  people.forEach((x, i) => assert.deepEqual(inTable(got, x), Buffer.from(pub(today, days[i]))));
  const later = Buffer.from(pub(today + 1, days[0]));
  assert.ok(!got.includes(later), "tomorrow's key isn't shown");
  assert.equal((await realFetch(`${at}/api/days?have=${got.subarray(0, 16).toString('hex')}`)).status, 204);
  assert.equal((await realFetch(`${at}/api/days?have=x`)).status, 200);
  // Sorted by a hash of the key, so the order says nothing about who came first.
  const ids = Array.from({ length: 5 }, (_, i) => got.toString('hex', 20 + i * DAY_RECORD, 36 + i * DAY_RECORD));
  assert.deepEqual(ids, [...ids].sort());
  const other = startDays(today);
  station.setDays([{ sign: people[0].sign, first: today, keys: publicDays(other, today) }]);
  const row = (day) => station.daysAt(day).find((x) => Buffer.from(x.who).equals(Buffer.from(dayId(people[0].publicKey))));
  assert.deepEqual(Buffer.from(row(today).key), Buffer.from(pub(today, other)));
  assert.deepEqual(Buffer.from(row(today + DAYS_AHEAD - 1).key), Buffer.from(pub(today + DAYS_AHEAD - 1, other)), 'the last day');
});

test('daily keys go when their days are over, and when the call sign does', async (t) => {
  const { file, station } = await online(t, { keysMax: 2 });
  const [ann, bob, eve] = [person(), person(), person()], today = dayAt(Date.now());
  const db = new DatabaseSync(file);
  t.after(() => db.close());
  const rows = () => db.prepare('SELECT COUNT(*) n FROM days').get().n;
  const hand = (who) => station.setDays([{ sign: who.sign, first: today, keys: publicDays(startDays(today), today) }])[0];
  station.registerAll([ann.publicKey, bob.publicKey]);
  assert.deepEqual([hand(ann), hand(bob), hand(eve)], [204, 204, 404], "Eve isn't listed");
  assert.ok(station.dropKey(ann.sign));
  assert.equal(rows(), 1);
  hand(ann);
  station.register(ann.publicKey);
  hand(ann);
  assert.equal(rows(), 2);
  station.register(eve.publicKey); // the list is full, so she takes somebody's place
  assert.equal(rows(), 1);
  assert.equal(station.daysAt(today + DAYS_AHEAD - 1).length, 1);
  assert.equal(station.daysAt(today + DAYS_AHEAD).length, 0);
  const slotOn = (day) => day * 2880;
  station.air(slotOn(today + DAYS_AHEAD));
  assert.equal(rows(), 1);
  station.air(slotOn(today + DAYS_AHEAD + 1));
  assert.equal(rows(), 0, 'gone without anybody asking for the table');
});

test('a station that holds a reply back sees no saving or drawing until it lets go', async () => {
  for (const held of ['/api/keys', '/api/days/challenge', '/api/days']) {
    const seed = c.newSeed(), own = c.keysFromSeed(seed), today = dayAt(Date.now()), slot = Math.floor(Date.now() / 30_000) - 5;
    const storage = new Map([['ns-vault', JSON.stringify(closeVault(lock, { seed: seedText(seed), inbox: [], erased: [], contacts: [], days: packDays(startDays(today - DAYS_KEPT)) }))]]);
    const before = storage.get('ns-vault');
    let letGo, fed = 0;
    const page = await openPage(storage, ({ path, since }) => {
      if (path === held) return new Promise((r) => { letGo = () => r({ status: 503 }); });
      if (path === '/api/days/challenge') return { body: makeChallenge(own.publicKey).challenge };
      if (path !== '/api/broadcasts') return { status: 204 };
      if (since < slot) fed++;
      return { body: since < slot ? packSlot(slot, [c.seal(own.publicKey, 'ours')]) : new Uint8Array(0) };
    });
    page.$('unlock-pass').value = PASS;
    page.$('unlock').submit(); // doesn't end while /api/keys is held
    await until(() => letGo);
    const count = fed;
    await until(() => fed > count || fed > 1);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(page.$('inbox').children.length, 0, held);
    assert.equal(storage.get('ns-vault'), before, held);
    letGo();
    await until(() => /ours/.test(page.$('inbox').textContent));
    page.close();
  }
});

test('the page hands them out after an unlock, once, and only when they are saved and the clock is right', async (t) => {
  const { station, at } = await online(t);
  const seed = c.newSeed(), today = dayAt(Date.now());
  const vault = (days) => new Map([['ns-vault', JSON.stringify(closeVault(lock, { seed: seedText(seed), inbox: [], erased: [], contacts: [], days: packDays(days) }))]]);
  const pass = async ({ path, since, body }) => {
    const res = await realFetch(`${at}${path}${path === '/api/broadcasts' ? `?since=${since}` : ''}`, body ? { method: 'POST', body, headers: { Origin: at } } : {});
    return { status: res.status, body: res.status === 204 ? null : new Uint8Array(await res.arrayBuffer()) };
  };
  const visit = async (storage, station) => {
    const page = await openPage(storage, station);
    page.$('unlock-pass').value = PASS;
    await page.$('unlock').submit();
    return page;
  };
  const asked = (page, path) => page.requests.filter((r) => r.path === path).length;
  const days = startDays(today - DAYS_KEPT);
  let page = await visit(vault(days), pass);
  await until(() => station.daysAt(today).length);
  assert.deepEqual(Buffer.from(station.daysAt(today)[0].key), Buffer.from(pub(today, days)));
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(asked(page, '/api/days'), 1);
  assert.equal(asked(page, '/api/days/challenge'), 1);
  page.close();
  // A vault from before daily keys, in a browser with no room left: a reload would lose them.
  const old = new Map([['ns-vault', JSON.stringify(closeVault(lock, { seed: seedText(seed), inbox: [], erased: [], contacts: [] }))]]);
  old.full = (k) => k === 'ns-vault';
  page = await visit(old, pass);
  await until(() => asked(page, '/api/keys'));
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(asked(page, '/api/days/challenge'), 0);
  page.close();
  // The station's clock is ten days ahead of ours.
  page = await visit(vault(days), async (r) => ({ ...await pass(r), time: Date.now() + 10 * 86400_000 }));
  await until(() => asked(page, '/api/keys'));
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(asked(page, '/api/days/challenge'), 0);
  page.close();
  assert.deepEqual(Buffer.from(station.daysAt(today)[0].key), Buffer.from(pub(today, days)));
});
