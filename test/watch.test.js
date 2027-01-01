// Alerts while the extension's page is closed, and how the page hands over and wipes the key.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/crypto.js';
import { packSlot } from '../src/feed.js';
import { closeVault, newLock } from '../src/vault.js';
import { UNLOCKED, check, startWatch, stopWatch, watching } from '../src/watch.js';
import { openPage } from './fake-page.js';

const SLOT = 30_000;
const now = Math.floor(Date.now() / SLOT);
const me = c.keysFromSeed(c.newSeed());
const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

// Stands in for Chrome. feed maps a slot to its packets.
function setUp(feed = {}) {
  const s = { memory: {}, alarm: false, shown: [], asked: [], held: [], feed, time: () => now * SLOT, page: 100, during: null };
  define('chrome', {
    storage: { session: {
      get: async (k) => Object.fromEntries([k].flat().filter((x) => x in s.memory).map((x) => [x, structuredClone(s.memory[x])])),
      set: async (o) => { Object.assign(s.memory, structuredClone(o)); },
      remove: async (k) => { for (const x of k) delete s.memory[x]; },
    } },
    alarms: { create: async () => { s.alarm = true; }, clear: async () => { s.alarm = false; } },
  });
  define('navigator', { locks: { query: async () => ({ held: s.held.map((name) => ({ name })) }) } });
  define('Notification', { permission: 'granted' });
  define('self', { registration: { showNotification: async (title, options) => { s.shown.push({ title, ...options }); } } });
  define('fetch', async (address) => {
    const since = Number(new URL(address).searchParams.get('since'));
    s.asked.push(since);
    await s.during?.();
    const slots = Object.keys(s.feed).map(Number).filter((n) => n > since).slice(0, s.page);
    return new Response(Buffer.concat(slots.map((n) => packSlot(n, s.feed[n]))), { headers: { 'X-Station-Time': String(s.time()) } });
  });
  return s;
}
const look = () => check('https://station.test');

test('a freq gives one alert that says nothing about it, and a quiet station none', async () => {
  const s = setUp({ [now - 2]: [c.decoy()], [now - 1]: [c.decoy(), c.decoy()] });
  await startWatch(me.secretKey, now - 3);
  assert.equal(s.alarm, true);
  await look();
  assert.deepEqual(s.shown, []);
  s.feed[now] = [c.decoy(), c.seal(me.publicKey, 'secret words')];
  await look();
  assert.deepEqual(s.shown, [{ title: 'ColdFreq', body: "You've got a freq. Open ColdFreq to read it.", tag: 'coldfreq', renotify: true }]);
  await look();
  assert.equal(s.shown.length, 1);
});

test('the requests are the same whether or not a broadcast was for us', async () => {
  const asked = [];
  for (const mine of [false, true]) {
    const s = setUp(Object.fromEntries([5, 4, 3, 2, 1, 0].map((n) => [now - n, [mine && n === 4 ? c.seal(me.publicKey, 'x') : c.decoy()]])));
    s.page = 2;
    await startWatch(me.secretKey, now - 6);
    await look();
    await look();
    assert.equal(s.shown.length, mine ? 1 : 0);
    asked.push(s.asked);
  }
  assert.deepEqual(asked[0], asked[1]);
  assert.equal(asked[0].length, 4);
});

test('the copy of the key a check made is wiped, even when the station does not answer', async (t) => {
  for (const down of [false, true]) {
    const s = setUp({ [now]: [c.decoy()] });
    await startWatch(me.secretKey, now - 1);
    if (down) s.during = () => { throw new Error('offline'); };
    const copies = [], from = Uint8Array.from;
    const made = t.mock.method(Uint8Array, 'from', function (...args) { const out = from.apply(this, args); if (Buffer.compare(out, me.secretKey) === 0) copies.push(out); return out; });
    await look();
    made.mock.restore();
    assert.equal(copies.length, 1);
    assert.ok(copies[0].every((b) => b === 0));
  }
});

test('it leaves alerts to an unlocked page', async () => {
  const s = setUp({ [now]: [c.seal(me.publicKey, 'x')] });
  await startWatch(me.secretKey, now - 1);
  s.held = [UNLOCKED];
  await look();
  assert.deepEqual([s.asked.length, s.shown.length], [0, 0]);
  s.held = [];
  s.during = () => { s.held = [UNLOCKED]; }; // unlocked while we were asking
  await look();
  assert.equal(s.shown.length, 0);
});

test('wiping the key stops it, even in the middle of a check', async () => {
  const s = setUp({ [now]: [c.seal(me.publicKey, 'x')] });
  await startWatch(me.secretKey, now - 1);
  s.during = stopWatch;
  await look();
  assert.deepEqual([s.shown.length, 'key' in s.memory, s.alarm, await watching()], [0, false, false, false]);
  assert.equal('at' in s.memory, false, 'and nothing about what it found is left');
  await look();
  assert.equal(s.asked.length, 1, 'no key, no request');
  await startWatch(me.secretKey, now - 1);
  Notification.permission = 'denied';
  await look();
  assert.equal('key' in s.memory, false, 'no use keeping it when alerts are blocked');
});

test('a bad station cannot trap it or skip it ahead, and a failed check is tried again', async () => {
  const s = setUp({ [now]: [c.decoy()], [now + 500]: [c.seal(me.publicKey, 'early')] });
  await startWatch(me.secretKey, now - 1);
  await look();
  assert.equal(s.memory.at.since, now, 'not into the future');
  assert.equal(s.shown.length, 0);
  let turn = 0;
  s.time = () => (turn++ % 2 ? now : now - 1000) * SLOT; // its clock keeps jumping
  s.feed = {};
  await look();
  assert.ok(s.asked.length < 100);
  s.time = () => now * SLOT;
  await startWatch(me.secretKey, now - 1);
  s.during = () => { throw new Error('offline'); };
  await look();
  assert.equal(s.memory.at.since, now - 1);
  s.during = null;
  s.feed = { [now]: [c.seal(me.publicKey, 'x')] };
  await look();
  assert.equal(s.shown.length, 1);
});

test('the page hands over the key only when asked, and Lock now wipes it', async () => {
  const PASS = 'four random words here';
  const seed = c.newSeed(), keys = c.keysFromSeed(seed);
  const vault = closeVault(await newLock(PASS), { seed: c.toBase32(Uint8Array.of(...seed, 0), 52).match(/.{4}/g).join('-'), inbox: [], erased: [], contacts: [] });
  const storage = new Map([['ns-vault', JSON.stringify(vault)]]);
  const s = setUp();
  const { chrome } = globalThis;
  define('Notification', class { static permission = 'granted'; static requestPermission = async () => 'granted'; });
  const until = async (done) => { for (let i = 0; !done(); i++) { assert.ok(i < 400, 'took too long'); await new Promise((r) => setTimeout(r, 20)); } };
  let at = Math.floor(Date.now() / SLOT) - 6;
  const page = await openPage(storage, ({ path, since }) => (path !== '/api/broadcasts' ? { status: 204 } : { body: since < at + 1 ? packSlot(at += 1, [c.decoy()]) : new Uint8Array(0) }));
  globalThis.chrome = chrome;
  page.$('unlock-pass').value = PASS;
  await page.$('unlock').submit();
  assert.equal(page.$('away').hidden, true, 'only once alerts are on');
  await page.$('alerts').onclick();
  assert.equal(page.$('away').hidden, false);
  await until(() => page.$('log').children.length);
  assert.equal('key' in s.memory, false, 'off until turned on');
  await page.$('away').onclick();
  await until(() => s.memory.key);
  assert.equal(s.memory.key, Buffer.from(keys.secretKey).toString('hex'));
  assert.ok(![...storage.values()].some((v) => v.includes(s.memory.key)), 'never in storage that reaches the disk');
  await page.$('away').onclick();
  assert.equal('key' in s.memory, false);
  await page.$('away').onclick();
  await until(() => s.memory.key);
  let reloaded = false;
  location.reload = () => { reloaded = true; assert.equal('key' in s.memory, false, 'wiped before the page goes'); };
  page.$('lock-now').onclick();
  await until(() => reloaded);
  assert.equal(s.alarm, false);
  page.close();
});
