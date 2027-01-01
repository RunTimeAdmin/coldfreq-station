import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/crypto.js';
import { createServer, createStation } from '../server.js';
import { TWO_PERSON_DAILY_MAX, combineTwoPerson, parseTwoPerson } from '../src/twoperson.js';
import { DAILY_TEXT_MAX, DAYS_AHEAD, DAYS_KEPT, DAY_RECORD, dayAt, dayId, dayKey, lockTo, moveDays, openDaily, packDayPost, packDayTable, packDays, publicDays, readDayTable, readDays, sealDaily, startDays } from '../src/day-keys.js';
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

test('a flood of challenges leaves room for the next person, and the list stays small', async (t) => {
  const { station, post, ask } = await online(t, { share: 200 });
  const [ann, eve] = [person(), person()];
  station.register(ann.publicKey);
  station.register(eve.publicKey);
  const today = dayAt(Date.now()), keys = publicDays(startDays(today), today);
  const send = async (who, challenge) => (await post('/api/days', packDayPost(challenge, who.secretKey, who.sign, today, keys))).status;
  const flood = async (n) => { for (let i = 0; i < n; i += 50) await Promise.all(Array.from({ length: 50 }, () => ask(eve))); };
  const first = await Promise.all(Array.from({ length: 30 }, () => ask(eve)));
  await flood(1000);
  const res = await post('/api/days/challenge', ann.publicKey);
  assert.equal(res.status, 200);
  assert.equal(await send(ann, new Uint8Array(await res.arrayBuffer())), 204);
  await flood(500);
  const kept = (await Promise.all(first.map((x) => send(eve, x)))).filter((status) => status === 204);
  assert.ok(kept.length < 30, 'old ones are dropped'); // the chance of all 30 staying is under one in a million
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
// ---- sending with them

const today = () => dayAt(Date.now());
const tableOf = (list, day = today()) => packDayTable(day, list.map(([who, key]) => ({ who: dayId(who.publicKey), key })).sort((a, b) => Buffer.compare(a.who, b.who))); // as the station does

test('the page reads the table the station packs, and works out the tag itself', () => {
  const people = Array.from({ length: 3 }, person), keys = people.map(() => pub(today(), startDays(today())));
  const data = tableOf(people.map((x, i) => [x, keys[i]]));
  const got = readDayTable(data);
  assert.equal(got.day, today());
  assert.equal(got.keys.size, 3);
  people.forEach((x, i) => assert.deepEqual(got.keys.get(Buffer.from(dayId(x.publicKey)).toString('hex')), keys[i]));
  assert.equal(got.tag, Buffer.from(data.subarray(0, 16)).toString('hex'));
  const marked = data.slice();
  marked.fill(7, 0, 16);
  assert.equal(readDayTable(marked).tag, got.tag, 'a station cannot mark a page with a tag of its own');
  const rows = [0, 1, 2].map((i) => data.slice(20 + i * DAY_RECORD, 20 + (i + 1) * DAY_RECORD)), top = data.slice(0, 20);
  for (const [why, parts] of Object.entries({ 'another order': [top, rows[1], rows[0], rows[2]], 'the same person twice': [top, rows[0], rows[0]], 'bytes left over': [data, Buffer.from('x')], 'too short': [Buffer.alloc(5)] })) {
    assert.throws(() => readDayTable(new Uint8Array(Buffer.concat(parts))), /Not a table/, why);
  }
  assert.equal(readDayTable(tableOf([], 12345)).tag, '', 'an empty table has no tag, or its day could be a mark');
});

// Sends one freq. Returns the packets, the requests it made, the note and what's left in the box.
async function send(to, { table = tableOf([]), keys = [to.publicKey], contact = null, text = 'meet at noon' } = {}) {
  const seed = c.newSeed(), packets = [];
  const contacts = contact ? [{ name: 'Ann', sign: to.sign, ...contact }] : [];
  const storage = new Map([['ns-vault', JSON.stringify(closeVault(lock, { seed: seedText(seed), inbox: [], erased: [], contacts, days: packDays(startDays(today() - DAYS_KEPT)) }))]]);
  const page = await openPage(storage, ({ path, body }) => {
    if (path === '/api/keys' && !body) return { body: Buffer.concat(keys) };
    if (path === '/api/days' && !body) return { body: table };
    if (path === '/api/send') { packets.push(body); return { status: 202 }; }
    return path === '/api/broadcasts' ? { body: new Uint8Array(0) } : { status: 204 };
  });
  page.$('unlock-pass').value = PASS;
  await page.$('unlock').submit();
  await new Promise((r) => setTimeout(r, 150));
  const from = page.requests.length;
  page.$('to').value = to.sign;
  page.$('text').value = text;
  await page.$('send').submit();
  const requests = page.requests.slice(from).map((r) => r.path);
  const result = { packets, requests, note: page.$('send-note').textContent, left: page.$('text').value };
  page.close();
  return { ...result, contacts: (await openVault(PASS, JSON.parse(storage.get('ns-vault')))).data.contacts };
}
// Sends one two-person message, trying again for each extra round. A round says what the station's table holds and what it answers.
async function sendTwo(people, rounds, { contacts = [], text = 'meet at noon' } = {}) {
  let round, packets;
  const saved = contacts.map((x, i) => ({ name: `Friend ${i}`, sign: x.sign, daily: true }));
  const storage = new Map([['ns-vault', JSON.stringify(closeVault(lock, { seed: seedText(c.newSeed()), inbox: [], erased: [], contacts: saved, days: packDays(startDays(today() - DAYS_KEPT)) }))]]);
  const page = await openPage(storage, ({ path, body }) => {
    if (path === '/api/keys' && !body) return { body: Buffer.concat(people.map((x) => x.publicKey)) };
    if (path === '/api/days' && !body) return { body: round?.table ?? tableOf([]) };
    if (path === '/api/send') { packets.push(body); return { status: round.answers?.[packets.length - 1] ?? 202 }; }
    return path === '/api/broadcasts' ? { body: new Uint8Array(0) } : { status: 204 };
  });
  page.$('unlock-pass').value = PASS;
  await page.$('unlock').submit();
  await new Promise((r) => setTimeout(r, 150));
  Object.assign(page.$('two-person-toggle'), { checked: true });
  page.$('to').value = people[0].sign;
  page.$('to2').value = people[1].sign;
  page.$('text').value = text;
  const seen = [];
  for (round of rounds) {
    packets = [];
    const from = page.requests.length;
    await page.$('send').submit();
    seen.push({ packets, requests: page.requests.slice(from).map((r) => r.path), note: page.$('send-note').textContent, left: page.$('text').value });
  }
  page.close();
  return { seen, contacts: (await openVault(PASS, JSON.parse(storage.get('ns-vault')))).data.contacts };
}
const ASKS = ['/api/keys/index', '/api/keys', '/api/days', '/api/send'];

test('a freq uses the daily key if there is one, and says so if not', async () => {
  const ann = person(), days = startDays(today());
  const locked = await send(ann, { table: tableOf([[person(), pub(today(), startDays(today()))], [ann, pub(today(), days)]]), contact: {} });
  const got = c.open(ann.secretKey, locked.packets[0]);
  assert.ok(got.daily && got.text === undefined, 'the permanent key only opens the outer layer');
  assert.equal(openDaily(got.daily, days).text, 'meet at noon');
  assert.doesNotMatch(locked.note, /daily key/);
  assert.equal(locked.left, '');
  assert.equal(locked.contacts[0].daily, true, 'remembered for next time');
  const plain = await send(ann, { contact: {} });
  assert.equal(c.open(ann.secretKey, plain.packets[0]).text, 'meet at noon');
  assert.match(plain.note, /don't have a daily key yet/);
  assert.equal(plain.contacts[0].daily, undefined);
  assert.deepEqual([locked.requests, plain.requests], [ASKS, ASKS]);
});

test('a daily key that has gone missing or does not work sends filler, and the page says why', async () => {
  const ann = person(), days = startDays(today());
  const cases = [
    { contact: { daily: true } }, // the station leaves it out
    { contact: { daily: true }, table: tableOf([[ann, new Uint8Array(32)]]) },
    { contact: {}, table: tableOf([[ann, new Uint8Array(32)]]) }, // a key that would make the shared secret all zeros
  ];
  for (const options of cases) {
    const got = await send(ann, options);
    assert.deepEqual(got.requests, ASKS, 'the same requests as any other');
    assert.equal(got.packets[0].length, c.PACKET_SIZE);
    assert.equal(c.open(ann.secretKey, got.packets[0]), null, 'nobody can open it');
    assert.match(got.note, /wasn't sent/);
    assert.equal(got.left, 'meet at noon');
  }
  const back = await send(ann, { contact: { daily: true }, table: tableOf([[ann, pub(today(), days)]]) });
  assert.ok(c.open(ann.secretKey, back.packets[0]).daily);
  const unlisted = await send(ann, { keys: [person().publicKey] });
  assert.deepEqual(unlisted.requests, ASKS);
  assert.match(unlisted.note, /isn't on the station's list/);
});

test('an earlier try without a daily key is mentioned once, when a later one goes through', async () => {
  const ann = person(), days = startDays(today()), packets = [];
  let table = tableOf([]), status = 500;
  const page = await openPage(new Map(), ({ path, body }) => {
    if (path === '/api/keys') return { body: ann.publicKey };
    if (path === '/api/days') return { body: table };
    if (path === '/api/send') { packets.push(body); return { status }; }
    return path === '/api/broadcasts' ? { body: new Uint8Array(0) } : { status: 204 };
  });
  const go = async () => { page.$('to').value = ann.sign; page.$('text').value = 'hello'; await page.$('send').submit(); return page.$('send-note').textContent; };
  assert.match(await go(), /didn't reach the station/);
  table = tableOf([[ann, pub(today(), days)]]);
  status = 202;
  assert.match(await go(), /earlier try went out without a daily key/);
  assert.doesNotMatch(await go(), /daily key/);
  page.close();
  assert.deepEqual(packets.map((p) => Boolean(c.open(ann.secretKey, p).daily)), [false, true, true]);
});

test('keys for another day are not used', async () => {
  const ann = person();
  for (const off of [-3, 2, 29]) {
    const got = await send(ann, { table: tableOf([[ann, pub(today() + 30, startDays(today()))]], today() + off) });
    assert.deepEqual(got.requests, ASKS.slice(0, 3));
    assert.match(got.note, /another day, so nothing was sent/);
  }
});

test('the longest freq fits a daily key, with room for a proof and a signature', async () => {
  const ann = person(), days = startDays(today()), table = tableOf([[ann, pub(today(), days)]]);
  const text = 'x'.repeat(DAILY_TEXT_MAX);
  const got = await send(ann, { table, text });
  assert.equal(openDaily(c.open(ann.secretKey, got.packets[0]).daily, days).text, text);
  assert.match((await send(ann, { table, text: `${text}x` })).note, /too long/);
  const both = lockTo(ann.publicKey, false, readDayTable(table), 'hi', () => new Uint8Array(16).fill(1), (to) => { assert.deepEqual(to, ann.publicKey); return new Uint8Array(33).fill(2); });
  assert.ok(both.daily);
  assert.equal(openDaily(c.open(ann.secretKey, both.packet).daily, days).text, 'hi');
});

test('each half of a two-person message uses that person\'s daily key, and the page says so if one has none', async () => {
  const [ann, bob] = [person(), person()], [annDays, bobDays] = [startDays(today()), startDays(today())];
  const row = [[ann, pub(today(), annDays)], [bob, pub(today(), bobDays)]];
  const text = 'x'.repeat(TWO_PERSON_DAILY_MAX);
  const both = await sendTwo([ann, bob], [{ table: tableOf(row) }], { text, contacts: [ann, bob] });
  const [a, b] = both.seen[0].packets.map((p, i) => c.open([ann, bob][i].secretKey, p));
  assert.ok(a.daily && b.daily && a.text === undefined && b.text === undefined, 'the permanent keys only open the outer layer');
  const half = parseTwoPerson(openDaily(a.daily, annDays).text), other = parseTwoPerson(openDaily(b.daily, bobDays).text);
  assert.equal(combineTwoPerson(half, other.shareHex), text);
  assert.doesNotMatch(both.seen[0].note, /daily key/);
  assert.equal(both.seen[0].left, '');
  assert.match((await sendTwo([ann, bob], [{ table: tableOf(row) }], { text: `${text}x` })).seen[0].note, /too long/);
  const one = await sendTwo([ann, bob], [{ table: tableOf([row[0]]) }]);
  assert.ok(c.open(ann.secretKey, one.seen[0].packets[0]).daily);
  assert.ok(parseTwoPerson(c.open(bob.secretKey, one.seen[0].packets[1]).text));
  assert.match(one.seen[0].note, /locked into 2 packets.*went out without a daily key/);
  assert.deepEqual(one.seen[0].requests, both.seen[0].requests);
  // The station hides the keys, keeps the packet and says no, then has the keys after all.
  const sly = await sendTwo([ann, bob], [{ answers: [500] }, { table: tableOf(row) }]);
  assert.ok(sly.seen[1].packets.every((p, i) => c.open([ann, bob][i].secretKey, p).daily));
  assert.match(sly.seen[1].note, /went out without a daily key/);
});

test('if a daily key goes missing for one half, neither half is sent', async () => {
  const [ann, bob] = [person(), person()], [annDays, bobDays] = [startDays(today()), startDays(today())];
  const [annRow, bobRow] = [[ann, pub(today(), annDays)], [bob, pub(today(), bobDays)]];
  const opens = (packets) => packets.map((p) => Boolean(c.open(ann.secretKey, p) || c.open(bob.secretKey, p)));
  for (const [table, who] of [[tableOf([bobRow]), /for officer A,/], [tableOf([annRow]), /for officer B,/], [tableOf([]), /for either of them,/], [tableOf([annRow, [bob, new Uint8Array(32)]]), /for officer B,/]]) {
    const { seen: [got] } = await sendTwo([ann, bob], [{ table }], { contacts: [ann, bob] });
    assert.deepEqual(opens(got.packets), [false, false]);
    assert.deepEqual(got.requests, [...ASKS, '/api/send']);
    assert.match(got.note, who);
    assert.equal(got.left, 'meet at noon');
  }
  // Ann's half got through, so hers going missing afterwards doesn't hold up Bob's. Bob's going missing does.
  const all = tableOf([annRow, bobRow]);
  const late = await sendTwo([ann, bob], [{ table: all, answers: [202, 500] }, { table: tableOf([annRow]) }, { table: tableOf([bobRow]) }], { contacts: [ann, bob] });
  assert.deepEqual(late.seen.map((r) => r.packets.length), [2, 2, 2]);
  assert.match(late.seen[1].note, /so the other half wasn't sent/);
  assert.deepEqual([opens(late.seen[1].packets), opens(late.seen[2].packets).filter(Boolean).length], [[false, false], 1]);
  assert.match(late.seen[2].note, /locked into 2 packets/);
});

test('locking takes as long whether or not there is a daily key', () => {
  const ann = person(), days = startDays(today());
  const table = (list) => readDayTable(tableOf(list));
  const kinds = {
    daily: [ann.publicKey, true, table([[ann, pub(today(), days)]])],
    plain: [ann.publicKey, false, table([])],
    hidden: [ann.publicKey, true, table([])],
    broken: [ann.publicKey, true, table([[ann, new Uint8Array(32)]])],
    unlisted: [null, false, table([])],
  };
  // A busy computer can spoil a round. A real difference shows in all of them.
  const ratios = Array.from({ length: 3 }, () => {
    const took = Object.fromEntries(Object.keys(kinds).map((k) => [k, []]));
    for (let i = 0; i < 40; i++) {
      for (const [name, args] of Object.entries(kinds)) {
        const began = performance.now();
        lockTo(...args, 'hello');
        took[name].push(performance.now() - began);
      }
    }
    const quick = (list) => list.slice(5).sort((a, b) => a - b)[8];
    const all = Object.values(took).map(quick);
    return Math.max(...all) / Math.min(...all);
  });
  assert.ok(Math.min(...ratios) < 1.12, ratios.map((x) => x.toFixed(2)).join(' '));
});

test('a refused freq is not sent again without the daily key, and every send saves the same way', async () => {
  const ann = person(), days = startDays(today()), seed = c.newSeed();
  const storage = new Map([['ns-vault', JSON.stringify(closeVault(lock, { seed: seedText(seed), inbox: [], erased: [], contacts: [{ name: 'Ann', sign: ann.sign }], days: packDays(startDays(today() - DAYS_KEPT)) }))]]);
  const packets = [], saves = [];
  let table = tableOf([[ann, pub(today(), days)]]), status = 503, vault = storage.get('ns-vault');
  const page = await openPage(storage, ({ path, body }) => {
    if (path === '/api/keys' && !body) return { body: ann.publicKey };
    if (path === '/api/days' && !body) { vault = storage.get('ns-vault'); return { body: table }; }
    if (path === '/api/send') { packets.push(body); saves.push(storage.get('ns-vault') !== vault); vault = storage.get('ns-vault'); return { status }; }
    return path === '/api/broadcasts' ? { body: new Uint8Array(0) } : { status: 204 };
  });
  page.$('unlock-pass').value = PASS;
  await page.$('unlock').submit();
  await new Promise((r) => setTimeout(r, 150));
  const go = async (to) => { page.$('to').value = to; page.$('text').value = 'the same words'; await page.$('send').submit(); };
  await go(ann.sign);
  assert.ok(c.open(ann.secretKey, packets[0]).daily);
  assert.match(page.$('send-note').textContent, /crowded/);
  table = tableOf([]);
  status = 202;
  await go(ann.sign);
  assert.equal(c.open(ann.secretKey, packets[1]), null);
  assert.match(page.$('send-note').textContent, /wasn't sent/);
  await go(person().sign); // nobody we know, and not listed either
  assert.deepEqual(saves, [true, true, true], 'saved before each one went, whoever it was for');
  page.close();
});
