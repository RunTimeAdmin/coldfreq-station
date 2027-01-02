// A page that stays open, runs on a computer whose clock is wrong, or gets used at an awkward moment.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as c from '../src/crypto.js';
import { packSlot } from '../src/feed.js';
import { closeVault, newLock, openVault } from '../src/vault.js';
import { prove } from '../src/codeword.js';
import { sealNote } from '../src/puzzle.js';
import { openPage } from './fake-page.js';

const puzzles = Array.from({ length: 7 }, (_, i) => {
  const clues = [[`1234${i % 5 + 5}`, 1, 1]];
  return { clues, box: sealNote('01987', clues, `note ${i}`) };
});
const exercises = [1, 2, 3].map((n) => ({ id: `EX-0${n}`, title: `Drill ${n}`, brief: 'b', stages: [{ title: 's', prompt: 'p', box: '' }] }));
const SLOT = 30_000;
const MIDNIGHT = Math.floor(Date.now() / 86400_000) * 86400_000;
const until = async (done) => { for (let i = 0; !done(); i++) { assert.ok(i < 400, 'took too long'); await new Promise((r) => setTimeout(r, 20)); } };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const PASS = 'four random words here';

// A pretend speaker. Its parts stay, because the sound code is loaded once and keeps the first one it makes.
let tones = 0;
const param = { setValueAtTime() {}, linearRampToValueAtTime() {} };
class Node { gain = param; connect(to) { return to; } start() { tones++; } stop() { setTimeout(() => this.onended?.(), 5); } }
Object.assign(globalThis, { OscillatorNode: Node, GainNode: class { gain = param; connect(to) { return to; } } });
const speaker = (t) => {
  tones = 0;
  globalThis.AudioContext = class { currentTime = 0; resume = async () => {}; suspend = async () => {}; };
  t.after(() => { delete globalThis.AudioContext; });
};

async function account(inbox, contacts = []) {
  const seed = c.newSeed();
  const seedText = c.toBase32(Uint8Array.of(...seed, 0), 52).match(/.{4}/g).join('-');
  const vault = closeVault(await newLock(PASS), { seed: seedText, inbox, erased: [], contacts });
  return { me: c.keysFromSeed(seed), storage: new Map([['ns-vault', JSON.stringify(vault)]]) };
}

test('a fast computer clock does not stop the first broadcasts', async () => {
  for (const wrong of [3600_000, -3600_000]) {
    const time = () => Date.now() - wrong;
    const slot = () => Math.floor(time() / SLOT);
    const page = await openPage(new Map(), ({ path, since }) => {
      if (path !== '/api/broadcasts') return { status: 204, time: time() };
      const from = Math.max(since + 1, slot() - 20);
      return { time: time(), body: Buffer.concat(Array.from({ length: Math.max(0, slot() - from + 1) }, (_, i) => packSlot(from + i, [c.decoy()]))) };
    });
    await until(() => page.$('log').children.length >= 5);
    page.close();
  }
});

test('the page recovers when the computer clock jumps back', async () => {
  const real = Date.now;
  let jump = 0;
  Date.now = () => real() + jump;
  try {
    const page = await openPage(new Map(), ({ path }) => ({ time: real(), ...(path === '/api/broadcasts' ? { body: new Uint8Array(0) } : { status: 204 }) }));
    await pause(300);
    jump = -3600_000;
    const before = page.requests.length;
    await until(() => page.requests.length > before + 1);
    page.close();
  } finally { Date.now = real; }
});

test('unlocking before the station has told a very fast clock the time still finds missed messages', async () => {
  const real = Date.now;
  Date.now = () => real() + 2 * 86400_000;
  try {
    const { me, storage } = await account([]);
    const now = Math.floor(real() / SLOT);
    storage.set('ns-checked', String(now - 200));
    const packet = c.seal(me.publicKey, 'missed');
    let release;
    const first = new Promise((r) => { release = r; });
    const page = await openPage(storage, async ({ path, since }) => {
      await first;
      if (path !== '/api/broadcasts') return { status: 204, time: real() };
      return { time: real(), body: since < now - 100 ? packSlot(now - 100, [packet]) : new Uint8Array(0) };
    });
    page.$('unlock-pass').value = PASS;
    const unlocked = page.$('unlock').submit();
    await pause(1500);
    release();
    await unlocked;
    await until(() => page.$('inbox').children.length === 1);
    page.close();
  } finally { Date.now = real; }
});

test('a broken exercise reply does not make the page draw while the lock request is open', async () => {
  for (const bad of ['5', '{"id":"EX-1"}', JSON.stringify({ ...exercises[0], roster: null }), JSON.stringify({ ...exercises[0], stages: [null], roster: [] })]) {
    const slot = () => Math.floor(Date.now() / SLOT);
    let release;
    const page = await openPage(new Map(), ({ path, since }) => {
      if (path === '/api/broadcasts') return { body: since < slot() - 1 ? packSlot(slot() - 1, [c.decoy()]) : new Uint8Array(0) };
      if (path === '/api/exercise') return { body: bad };
      return new Promise((r) => { release = () => r({ status: 204 }); });
    });
    await until(() => release);
    await pause(300);
    assert.equal(page.$('log').children.length, 0);
    release();
    await until(() => page.$('log').children.length === 1);
    assert.doesNotMatch(page.$('state').textContent, /Lost/);
    page.close();
  }
});

test('an alert comes only when asked for and out of sight, and says nothing about the message', async () => {
  const shown = [];
  globalThis.Notification = class {
    static permission = 'default';
    static requestPermission = async () => (Notification.permission = 'granted');
    constructor(title, options) { shown.push({ title, ...options }); }
  };
  try {
    const { me, storage } = await account([]);
    const queue = [];
    const start = Math.floor(Date.now() / SLOT) - 6;
    let at = start;
    const page = await openPage(storage, ({ path, since }) => {
      if (path !== '/api/broadcasts') return { status: 204 };
      const packet = since < at + 1 && queue.shift();
      return { body: packet ? packSlot(at += 1, [packet]) : new Uint8Array(0) };
    });
    document.hasFocus = () => !document.hidden;
    page.$('unlock-pass').value = PASS;
    await page.$('unlock').submit();
    const arrive = async (text) => {
      const count = page.$('inbox').children.length;
      queue.push(c.seal(me.publicKey, text));
      await until(() => page.$('inbox').children.length === count + 1);
    };
    document.hidden = true;
    await arrive('one');
    assert.equal(shown.length, 0, 'off until turned on');
    assert.equal(page.$('alerts').hidden, false);
    await page.$('alerts').onclick();
    assert.equal(shown.length, 1, 'shows what one looks like');
    await arrive('secret two');
    assert.equal(shown.length, 2);
    // A picture or sound would be fetched from the station, which gives away whose broadcast it was.
    assert.deepEqual(shown[1], { title: 'ColdFreq', body: "You've got a freq. Open the ColdFreq tab to read it.", tag: 'coldfreq' });
    await pause(1500);
    assert.equal(shown.length, 2, 'once per message');
    document.hidden = false;
    await arrive('three');
    assert.equal(shown.length, 2, 'not while looking at the page');
    await page.$('alerts').onclick();
    document.hidden = true;
    await arrive('four');
    assert.equal(shown.length, 2, 'off again');
    page.close();
  } finally { delete globalThis.Notification; }
});

test('a freq makes a sound once, unless it is muted, and nothing extra is asked of the station', async (t) => {
  speaker(t);
  const { me, storage } = await account([]);
  const queue = [];
  let at = Math.floor(Date.now() / SLOT) - 6;
  const open = () => openPage(storage, ({ path, since }) => {
    if (path !== '/api/broadcasts') return { status: 204 };
    const packet = since < at + 1 && queue.shift();
    return { body: packet ? packSlot(at += 1, [packet]) : new Uint8Array(0) };
  }, '');
  let page = await open();
  page.$('unlock-pass').value = PASS;
  await page.$('unlock').submit();
  const arrive = async (packet, shows) => {
    const inbox = page.$('inbox').children.length, log = page.$('log').children.length;
    queue.push(packet);
    await until(() => (shows ? page.$('inbox').children.length > inbox : page.$('log').children.length > log));
    await pause(50);
  };
  assert.equal(page.$('chime').hidden, false);
  // Chrome asks for the icon again at the first sound, so it can't come from the station.
  assert.equal(decodeURIComponent(page.icon.getAttribute('href')), `data:image/svg+xml,${readFileSync(new URL('../public/icon.svg', import.meta.url), 'utf8').replaceAll('\r', '').trim()}`);
  page.click(); // the first one anywhere on the page lets it make sound
  await arrive(c.seal(me.publicKey, 'one'), true);
  assert.equal(tones, 4);
  await arrive(c.seal(c.keysFromSeed(c.newSeed()).publicKey, 'not ours'), false);
  await pause(1500);
  assert.equal(tones, 4, 'once, and never for somebody else');
  assert.deepEqual([...new Set(page.requests.map((r) => r.path))].filter((path) => /voice|wav|mp3|sound/.test(path)), []);
  page.$('chime').onclick();
  await arrive(c.seal(me.publicKey, 'two'), true);
  assert.equal(tones, 4, 'muted');
  page.close();
  page = await open();
  assert.match(page.$('chime').textContent, /Turn on/, 'still muted after a reload');
  page.$('chime').onclick();
  await pause(20);
  assert.equal(tones, 8, 'turning it on plays it');
  page.close();
});

test('locking wipes the key, keeps what was saved and needs the passphrase again', async () => {
  const { me, storage } = await account([{ slot: 5, id: 'a', text: 'kept' }]);
  const slot = Math.floor(Date.now() / SLOT) - 5;
  const quiet = { status: 204 };
  const air = [];
  const answer = ({ path, since }) => (path === '/api/broadcasts' ? { body: air.length && since < slot ? packSlot(slot, air) : new Uint8Array(0) } : quiet);
  let page = await openPage(storage, answer);
  let reloads = 0;
  location.reload = () => { reloads++; };
  page.$('unlock-pass').value = PASS;
  await page.$('unlock').submit();
  await until(() => page.$('inbox').children.length === 1);
  const vault = storage.get('ns-vault');
  page.$('lock-now').onclick();
  assert.equal(reloads, 1);
  assert.equal(storage.get('ns-vault'), vault);
  // The old page can run for a moment longer. It must not open or save anything.
  air.push(c.seal(me.publicKey, 'after'));
  await pause(2500);
  assert.equal(page.$('inbox').children.length, 1);
  assert.equal(storage.get('ns-vault'), vault);

  page = await openPage(storage, answer);
  assert.equal(page.$('locked').hidden, false);
  assert.equal(page.$('has-sign').hidden, true);
  assert.equal(page.$('inbox').children.length, 0);
  page.$('unlock-pass').value = PASS;
  await page.$('unlock').submit();
  await until(() => page.$('inbox').children.length === 2);
  page.close();
});

test('locking warns first when the newest messages could not be saved', async () => {
  const { me, storage } = await account([]);
  const slot = Math.floor(Date.now() / SLOT) - 5;
  const packet = c.seal(me.publicKey, 'unsaved');
  const page = await openPage(storage, ({ path, since }) => (path === '/api/broadcasts' ? { body: since < slot ? packSlot(slot, [packet]) : new Uint8Array(0) } : { status: 204 }));
  let reloads = 0, asked = 0, answer = false;
  location.reload = () => { reloads++; };
  globalThis.confirm = () => { asked++; return answer; };
  storage.full = (k) => k === 'ns-vault';
  page.$('unlock-pass').value = PASS;
  await page.$('unlock').submit();
  await until(() => /out of space/.test(page.$('sign-note').textContent) || page.$('inbox').children.length === 1);
  await pause(300);
  page.$('lock-now').onclick();
  assert.deepEqual([asked, reloads], [1, 0]);
  answer = true;
  page.$('lock-now').onclick();
  assert.deepEqual([asked, reloads], [2, 1]);
  page.close();
});

test('erase all leaves a message that has not been shown yet', async () => {
  const { me, storage } = await account(['a', 'b'].map((id) => ({ slot: 5, id, text: `old ${id}` })));
  const start = Date.now();
  const time = () => MIDNIGHT + 3000 + Date.now() - start; // the voice is still reading
  const now = MIDNIGHT / SLOT;
  const packet = c.seal(me.publicKey, 'new');
  let asked = false;
  const page = await openPage(storage, ({ path, since }) => {
    if (path !== '/api/broadcasts') return { status: 204, time: time() };
    if (since === now) asked = true;
    return { time: time(), body: since < now ? packSlot(now, [packet]) : new Uint8Array(0) };
  });
  page.$('unlock-pass').value = PASS;
  await page.$('unlock').submit();
  const saved = async () => (await openVault(PASS, JSON.parse(storage.get('ns-vault')))).data;
  const before = storage.get('ns-vault');
  await until(() => storage.get('ns-vault') !== before);
  assert.equal(page.$('inbox').children.length, 2, 'the new one waits for the voice');
  page.$('erase-all').onclick();
  page.close();
  const { inbox, erased } = await saved();
  assert.deepEqual(inbox.map((m) => m.text), ['new']);
  assert.deepEqual(erased.map((m) => m.id), ['a', 'b']);
});

// A station whose clock the test can move. It has nothing on the air, so the page asks again every second.
async function openAt(time, storage = new Map()) {
  const at = { base: time - Date.now(), lock: 5, exercise: 0, down: false };
  const real = performance.now.bind(performance);
  let skipped = 0;
  performance.now = () => real() + skipped;
  const page = await openPage(storage, ({ path }) => {
    const reply = { time: Date.now() + at.base };
    if (path === '/api/broadcasts') return { ...reply, body: new Uint8Array(0) };
    if (at.down) return { ...reply, status: 500 };
    if (path === '/api/puzzle') return at.lock ? { ...reply, body: JSON.stringify({ n: at.lock, clues: puzzles[at.lock - 1].clues, box: puzzles[at.lock - 1].box }) } : { ...reply, status: 204 };
    if (path === '/api/exercise') return at.exercise === null ? { ...reply, status: 204 } : { ...reply, body: JSON.stringify({ ...exercises[at.exercise], roster: [] }) };
    return { ...reply, status: 204 };
  });
  await until(() => !page.$('puzzle').hidden && !page.$('exercise').hidden);
  const move = async (to) => { at.base = to - Date.now(); skipped += 61_000; await pause(2300); };
  const turn = (i, key) => page.$('rings').children[i].onkeydown({ key, preventDefault() {} });
  const rings = () => page.$('rings').children.map((r) => r.textContent).join('');
  return { ...page, at, move, turn, rings, close() { page.close(); performance.now = real; } };
}
const title = (e) => `${e.id}: ${e.title}`;

test('a lock opened seconds after midnight is still today\'s lock', async () => {
  const page = await openAt(MIDNIGHT + 2000);
  page.turn(0, '7');
  await page.move(MIDNIGHT + 10_000);
  assert.equal(page.$('lock-title').textContent, 'Today\'s lock');
  assert.equal(page.$('lock-new').hidden, true);
  assert.equal(page.rings(), '70000');
  page.close();
});

test('an open tab gets the new lock, unless someone is working on the old one', async () => {
  const page = await openAt(MIDNIGHT - 60_000);
  page.at.lock = 6;
  await page.move(MIDNIGHT + 10_000);
  assert.equal(page.$('clues').children[0].children[0].textContent, puzzles[5].clues[0][0]);
  page.turn(0, '7');
  page.at.lock = 7;
  await page.move(MIDNIGHT + 86400_000 + 10_000);
  assert.equal(page.$('lock-title').textContent, 'An earlier lock');
  assert.equal(page.$('lock-new').hidden, false);
  assert.equal(page.rings(), '70000');
  await page.$('lock-new').onclick();
  assert.equal(page.$('clues').children[0].children[0].textContent, puzzles[6].clues[0][0]);
  await page.move(MIDNIGHT + 86400_000 + 80_000);
  assert.equal(page.$('lock-title').textContent, 'Today\'s lock');
  page.close();
});

test('an open tab gets the new exercise, unless someone is working on the old one', async () => {
  const page = await openAt(MIDNIGHT - 60_000);
  page.at.exercise = 1;
  page.at.down = true;
  await page.move(MIDNIGHT + 10_000);
  assert.equal(page.$('ex-title').textContent, title(exercises[0]), 'a failed try changes nothing');
  page.at.down = false;
  await page.move(MIDNIGHT + 80_000);
  assert.equal(page.$('ex-title').textContent, title(exercises[1]));
  page.$('ex-answer').value = 'HALF';
  page.at.exercise = 2;
  await page.move(MIDNIGHT + 86400_000 + 10_000);
  assert.equal(page.$('ex-title').textContent, title(exercises[1]));
  assert.equal(page.$('ex-new').hidden, false);
  await page.$('ex-new').onclick();
  assert.equal(page.$('ex-title').textContent, title(exercises[2]));
  assert.equal(page.$('ex-answer').value, '');
  assert.equal(page.$('ex-new').hidden, true);
  page.at.exercise = null;
  await page.move(MIDNIGHT + 2 * 86400_000 + 10_000);
  assert.equal(page.$('exercise').hidden, true, 'none on air');
  assert.equal(page.$('cond-badge').textContent, 'COND 5 · ROUTINE WATCH');
  page.close();
});

test('a proven message aired days late is not proven, even if the station turns its clock back', async () => {
  const friend = c.callSign(c.keysFromSeed(c.newSeed()).publicKey);
  const code = '07'.repeat(32);
  for (const [days, proven] of [[0, true], [3, false]]) {
    const { me, storage } = await account([], [{ name: 'Ann', sign: friend, code }]);
    const time = () => Date.now() - days * 86400_000;
    const sent = Math.floor(time() / SLOT) - 5;
    const packet = c.seal(me.publicKey, 'hi', (body) => prove(Buffer.from(code, 'hex'), friend, c.callSign(me.publicKey), sent, body));
    const page = await openPage(storage, ({ path, since }) => (path === '/api/broadcasts' ? { time: time(), body: since < sent + 1 ? packSlot(sent + 1, [packet]) : new Uint8Array(0) } : { status: 204, time: time() }));
    page.$('unlock-pass').value = PASS;
    await page.$('unlock').submit();
    await until(() => page.$('inbox').children.length === 1);
    assert.match(page.$('inbox').children[0].textContent, proven ? /Proven by code word: Ann/ : /Not proven/);
    page.close();
  }
});

test('a call sign deleted during an unlock stays deleted', async () => {
  const { storage } = await account([]);
  const page = await openPage(storage, ({ path }) => (path === '/api/broadcasts' ? { body: new Uint8Array(0) } : { status: 204 }));
  page.$('unlock-pass').value = PASS;
  const unlocking = page.$('unlock').submit();
  page.$('burn-locked').onclick();
  await unlocking;
  await pause(1500);
  assert.equal(page.$('has-sign').hidden, true);
  assert.equal(storage.has('ns-vault'), false);
  assert.ok(!page.requests.some((r) => r.path === '/api/keys'));
  page.close();
});

test('text typed while a message is sending is kept', async () => {
  const ann = c.keysFromSeed(c.newSeed()).publicKey;
  const page = await openPage(new Map(), ({ path }) => {
    if (path === '/api/keys') return { body: ann };
    if (path === '/api/send') { if (more) page.$('text').value = more; return { status: 202 }; }
    return path === '/api/broadcasts' ? { body: new Uint8Array(0) } : { status: 204 };
  });
  let more = 'the next one';
  page.$('to').value = c.callSign(ann);
  page.$('text').value = 'first ';
  await page.$('send').submit();
  assert.match(page.$('send-note').textContent, /waiting for a slot/);
  assert.equal(page.$('text').value, 'the next one');
  more = '';
  await page.$('send').submit();
  assert.equal(page.$('text').value, '');
  page.close();
});

test('the out of space note goes away once saving works, and a missed day ends the streak', async () => {
  const { storage } = await account(['a', 'b'].map((id) => ({ slot: 5, id, text: id })));
  storage.set('ns-streak', JSON.stringify({ lastN: 3, current: 3, best: 3 }));
  const page = await openAt(MIDNIGHT + 60_000, storage);
  assert.match(page.$('record-summary').textContent, /STREAK 0/);
  assert.equal(JSON.parse(storage.get('ns-streak')).best, 3);
  page.$('unlock-pass').value = PASS;
  await page.$('unlock').submit();
  storage.full = (k) => k === 'ns-vault';
  page.$('inbox').children[0].children[2].children[0].onclick();
  assert.match(page.$('sign-note').textContent, /out of space/);
  storage.full = null;
  page.$('inbox').children[0].children[2].children[0].onclick();
  assert.equal(page.$('sign-note').textContent, '');
  page.close();
});

test('an invite link that holds the key reaches someone the station does not list', async () => {
  const ann = c.keysFromSeed(c.newSeed());
  const sign = c.callSign(ann.publicKey);
  const { storage } = await account([]);
  const sentPackets = [];
  const page = await openPage(storage, ({ path, body }) => {
    if (path === '/api/keys') return body ? { status: 204 } : { body: c.keysFromSeed(c.newSeed()).publicKey };
    if (path === '/api/send') { sentPackets.push(body); return { status: 202 }; }
    return path === '/api/broadcasts' ? { body: new Uint8Array(0) } : { status: 204 };
  });
  page.$('unlock-pass').value = PASS;
  await page.$('unlock').submit();
  page.$('to').value = sign;
  page.$('text').value = 'hi';
  await page.$('send').submit();
  assert.match(page.$('send-note').textContent, /isn't on the station's list/);
  location.hash = new URL(c.inviteLink('https://station.test', sign, ann.publicKey)).hash;
  page.fire('hashchange');
  await page.$('send').submit();
  assert.match(page.$('send-note').textContent, /waiting for a slot/);
  assert.equal(c.open(ann.secretKey, sentPackets.at(-1)).text, 'hi');
  page.$('name').value = 'Ann';
  page.$('save-contact').submit();
  const vault = await openVault(PASS, JSON.parse(storage.get('ns-vault')));
  assert.equal(vault.data.contacts[0].key, Buffer.from(ann.publicKey).toString('hex'));
  page.close();
});

test('keys from invite links and sends are kept, and work for both halves and for ourselves', async () => {
  const people = [1, 2, 3].map(() => c.keysFromSeed(c.newSeed()));
  const [ann, bob, cat] = people.map((x) => c.callSign(x.publicKey));
  const { me, storage } = await account([], [{ name: 'Ann', sign: ann }, { name: 'Cat', sign: cat }]);
  let list = c.keysFromSeed(c.newSeed()).publicKey;
  const page = await openPage(storage, ({ path, body }) => {
    if (path === '/api/keys') return body ? { status: 204 } : { body: list };
    return path === '/api/broadcasts' ? { body: new Uint8Array(0) } : { status: path === '/api/send' ? 202 : 204 };
  });
  const follow = (i, cut) => { location.hash = new URL(c.inviteLink('https://station.test', c.callSign(people[i].publicKey), people[i].publicKey)).hash.slice(0, cut); page.fire('hashchange'); };
  const saved = async (name) => (await openVault(PASS, JSON.parse(storage.get('ns-vault')))).data.contacts.find((x) => x.name === name).key;
  const hex = (i) => Buffer.from(people[i].publicKey).toString('hex');
  follow(0); // before unlocking
  page.$('unlock-pass').value = PASS;
  await page.$('unlock').submit();
  assert.equal(await saved('Ann'), hex(0));
  follow(1, 900);
  assert.match(page.$('send-note').textContent, /cut short/);
  follow(1);
  page.$('two-person-toggle').checked = true;
  page.$('to').value = ann;
  page.$('to2').value = bob;
  page.$('text').value = 'both';
  await page.$('send').submit();
  assert.match(page.$('send-note').textContent, /locked into 2 packets/);
  page.$('two-person-toggle').checked = false;
  page.$('to').value = c.callSign(me.publicKey);
  page.$('text').value = 'me';
  await page.$('send').submit();
  assert.match(page.$('send-note').textContent, /waiting for a slot/);
  list = people[2].publicKey;
  page.$('to').value = cat;
  page.$('text').value = 'cat';
  await page.$('send').submit();
  assert.equal(await saved('Cat'), hex(2));
  page.close();
});

test('a busy station says so before and after sending, in our words only', async () => {
  const ann = c.keysFromSeed(c.newSeed()).publicKey;
  let wait = 0;
  const page = await openPage(new Map(), ({ path }) => {
    if (path === '/api/keys') return { body: ann, wait };
    if (path === '/api/send') return { status: 202, wait };
    return path === '/api/broadcasts' ? { body: new Uint8Array(0), wait } : { status: 204, wait };
  });
  const shows = async (done) => { for (let i = 0; !done(); i++) { assert.ok(i < 200, 'took too long'); await pause(25); } };
  const send = async () => {
    page.$('to').value = c.callSign(ann);
    page.$('text').value = 'hello';
    await page.$('send').submit();
    return page.$('send-note').textContent;
  };
  assert.equal(page.$('send-wait').hidden, true);
  assert.match(await send(), /waiting for a slot\. This page/);
  wait = 30;
  await shows(() => !page.$('send-wait').hidden);
  assert.match(page.$('send-wait').textContent, /about half an hour/);
  assert.match(await send(), /could take about half an hour\./);
  wait = 'constructor'; // a bad station can't put its own words on the page
  await shows(() => page.$('send-wait').hidden);
  assert.match(await send(), /waiting for a slot\. This page/);
  page.close();
});

test('Post to X opens a post with the share card in it, and the code is not', async () => {
  const code = '12345', clues = [[code, 5, 0]];
  const storage = new Map([['ns-puzzle', JSON.stringify({ n: 5, tries: 3, code, secs: 65 })], ['ns-exercise', JSON.stringify({ id: 'EX-01', stage: 1, rewards: ['r'] })]]);
  const page = await openPage(storage, ({ path }) => {
    if (path === '/api/broadcasts') return { body: new Uint8Array(0) };
    if (path === '/api/puzzle') return { body: JSON.stringify({ n: 5, clues, box: sealNote(code, clues, 'note') }) };
    if (path === '/api/exercise') return { body: JSON.stringify({ ...exercises[0], roster: [] }) };
    return { status: 204 };
  });
  await until(() => !page.$('puzzle').hidden && !page.$('exercise').hidden);
  page.$('lock-post').onclick();
  page.$('ex-post').onclick();
  const [lock, exercise] = ['lock-post', 'ex-post'].map((id) => new URL(page.$(id).href));
  page.close();
  for (const url of [lock, exercise]) assert.equal(url.origin + url.pathname, 'https://x.com/intent/post');
  assert.match(lock.searchParams.get('text'), /^COLDFREQ · LOCK #5\n.*Open on try 3.*\nhttps:\/\/station\.test$/);
  assert.ok(!lock.search.includes(code));
  assert.match(exercise.searchParams.get('text'), /^COLDFREQ · EX-01 \(Drill 1\)\n.*\nhttps:\/\/station\.test$/);
});

test('with only people I know on, a freq from anyone else waits in its own pile, without a sound or an alert', async (t) => {
  speaker(t);
  const alerts = [];
  globalThis.Notification = class { static permission = 'granted'; constructor(title) { alerts.push(title); } };
  try {
    const friend = c.callSign(c.keysFromSeed(c.newSeed()).publicKey);
    const code = '07'.repeat(32);
    const { me, storage } = await account([{ slot: 5, id: 'a', text: 'old stranger' }, { slot: 4, id: 'b', text: 'by words', words: true }, { slot: 3, id: 'd', text: 'from Ann', from: friend }], [{ name: 'Ann', sign: friend, code }]);
    storage.set('ns-alerts', 'true');
    const queue = [];
    let at = Math.floor(Date.now() / SLOT) - 6;
    const station = ({ path, since }) => {
      if (path !== '/api/broadcasts') return { status: 204 };
      const packet = since < at + 1 && queue.shift();
      return { body: packet ? packSlot(at += 1, [packet]) : new Uint8Array(0) };
    };
    let page = await openPage(storage, station);
    document.hasFocus = () => !document.hidden;
    const unlock = async () => { page.$('unlock-pass').value = PASS; await page.$('unlock').submit(); };
    const count = () => ['inbox', 'unknown-list'].map((id) => page.$(id).children.length);
    await unlock();
    assert.deepEqual(count(), [3, 0], 'off until turned on');
    page.$('only-known').onclick();
    assert.deepEqual(count(), [2, 1]);
    assert.match(page.$('unknown-list').textContent, /old stranger/);
    page.click();
    document.hidden = true;
    queue.push(c.seal(me.publicKey, 'new stranger'));
    await until(() => count()[1] === 2);
    await pause(1300);
    assert.deepEqual([tones, alerts.length], [0, 0]);
    const slot = at;
    queue.push(c.seal(me.publicKey, 'new from Ann', (body) => prove(Buffer.from(code, 'hex'), friend, c.callSign(me.publicKey), slot, body)));
    await until(() => count()[0] === 3);
    await pause(50);
    assert.deepEqual([tones, alerts.length], [4, 1]);
    page.$('only-known').onclick();
    assert.deepEqual(count(), [5, 0]);
    await pause(1300);
    assert.equal(tones, 4, 'old news makes no sound');
    page.$('only-known').onclick();
    page.$('erase-unknown').onclick();
    assert.deepEqual(count(), [3, 0], 'the rest stay');
    page.close();
    page = await openPage(storage, station);
    await unlock();
    assert.deepEqual(count(), [3, 0]);
    assert.match(page.$('only-known').textContent, /everyone/, 'still on after a reload');
    page.close();
  } finally { delete globalThis.Notification; }
});

test('blocking a proven sender erases what they send next, keeps the rest, and can be undone', async (t) => {
  speaker(t);
  const ann = c.callSign(c.keysFromSeed(c.newSeed()).publicKey);
  const code = '07'.repeat(32);
  const { me, storage } = await account([{ slot: 5, id: 'a', text: 'old from Ann', from: ann }, { slot: 4, id: 'b', text: 'a stranger' }], [{ name: 'Ann', sign: ann, code }]);
  let ahead = 0; // the station's clock moves on before each freq, so it airs after whatever was pressed
  let onAir = null;
  const send = (packet) => { ahead += 3 * SLOT; const slot = Math.floor((Date.now() + ahead) / SLOT) - 1; onAir = { slot, packet: packet(slot) }; };
  const station = ({ path, since }) => {
    const time = Date.now() + ahead;
    if (path !== '/api/broadcasts') return { status: 204, time };
    return { time, body: onAir && since < onAir.slot ? packSlot(onAir.slot, [onAir.packet]) : new Uint8Array(0) };
  };
  const fromAnn = (text) => (slot) => c.seal(me.publicKey, text, (body) => prove(Buffer.from(code, 'hex'), ann, c.callSign(me.publicKey), slot, body));
  const texts = () => page.$('inbox').children.map((li) => li.children[1].textContent);
  const buttons = (i) => page.$('inbox').children[i].children[2].children;
  const unlock = async () => { page.$('unlock-pass').value = PASS; await page.$('unlock').submit(); };
  const saved = async () => (await openVault(PASS, JSON.parse(storage.get('ns-vault')))).data;
  let page = await openPage(storage, station);
  await unlock();
  page.click();
  assert.equal(buttons(1).length, 1, 'nothing to block on one that proves nothing');
  assert.equal(buttons(0)[1].textContent, 'Block');
  buttons(0)[1].onclick();
  assert.equal(buttons(0)[1].textContent, 'Unblock');
  assert.match(page.$('blocked').textContent, new RegExp(`Ann, ${ann}`));
  const before = storage.get('ns-vault');
  send(fromAnn('again'));
  await until(() => storage.get('ns-vault') !== before);
  assert.deepEqual(texts(), ['old from Ann', 'a stranger']);
  assert.equal(tones, 0);
  const { inbox, erased } = await saved();
  assert.deepEqual([inbox.length, erased.length], [2, 1]);
  send(() => c.seal(me.publicKey, 'hello'));
  await until(() => texts().includes('hello'));
  page.close();
  page = await openPage(storage, station);
  await unlock();
  assert.equal(page.$('blocked-box').hidden, false, 'still blocked after a reload');
  page.$('blocked').children[0].children[1].onclick();
  assert.equal(page.$('blocked-box').hidden, true);
  send(fromAnn('back again'));
  await until(() => texts().includes('back again'));
  page.close();
});
