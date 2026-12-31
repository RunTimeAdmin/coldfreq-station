import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/crypto.js';
import { DAILY_TEXT_MAX, DAYS_KEPT, dayAt, dayKey, moveDays, openDaily, packDays, readDays, sealDaily, startDays } from '../src/day-keys.js';
import { makeBackup, openBackup } from '../src/backup.js';
import { packSlot } from '../src/feed.js';
import { seedText } from '../src/recovery.js';
import { closeVault, newLock, openVault } from '../src/vault.js';
import { openPage } from './fake-page.js';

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
