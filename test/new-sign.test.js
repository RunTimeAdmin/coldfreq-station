// A new call sign works at once and is only saved when it gets a passphrase.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/crypto.js';
import { packSlot } from '../src/feed.js';
import { openVault } from '../src/vault.js';
import { packTable } from '../src/names.js';
import { openPage } from './fake-page.js';

const PASS = 'four words of rubbish';
const slot = () => Math.floor(Date.now() / 30_000);
const until = async (done) => { for (let i = 0; i < 300; i++) { if (done()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail('timed out'); };
const leaves = (page) => { let asked = false; page.fire('beforeunload', { preventDefault() { asked = true; } }); return !asked; };
const SAVED_ONLY = ['lock-now', 'save-backup', 'change-pass', 'name-box'];

function station({ list = () => 204 } = {}) {
  const queue = [], posted = [];
  let at = slot() - 6;
  const answer = ({ path, since, body }) => {
    if (path === '/api/broadcasts') {
      const packet = since < at + 1 && queue.shift();
      return { body: packet ? packSlot(at += 1, [packet]) : new Uint8Array(0) };
    }
    if (path === '/api/names') return { body: packTable([]) };
    if (body) posted.push(path);
    return { status: path === '/api/keys' ? list() : 204, body: null };
  };
  return { queue, posted, answer };
}

async function press(storage, st) {
  const page = await openPage(storage, st.answer, '');
  const made = [];
  const real = crypto.getRandomValues;
  crypto.getRandomValues = function (a) { const out = real.call(crypto, a); if (a.length === 32) made.push(a); return out; };
  try { await page.$('make').onclick(); } finally { crypto.getRandomValues = real; }
  const key = made.map((seed) => c.keysFromSeed(seed)).find((k) => c.callSign(k.publicKey) === page.$('sign').textContent);
  assert.ok(key, 'found the key behind the call sign');
  return { page, key };
}

test('one press gives a call sign that receives, and a passphrase later saves all of it', async () => {
  const storage = new Map(), st = station();
  const { page, key } = await press(storage, st);
  assert.equal(page.$('sign-box').hidden, false);
  assert.equal(page.$('choose').hidden, false);
  assert.equal(page.$('keep-why').hidden, false);
  assert.deepEqual(st.posted, ['/api/keys'], 'listed, so people can write');
  for (const id of SAVED_ONLY) assert.equal(page.$(id).hidden, true, id);

  st.queue.push(c.seal(key.publicKey, 'before the passphrase'));
  await until(() => page.$('inbox').children.length === 1);
  page.$('to').value = c.callSign(c.keysFromSeed(c.newSeed()).publicKey);
  page.$('name').value = 'Ann';
  page.$('save-contact').onsubmit({ preventDefault() {} });
  assert.match(page.$('send-note').textContent, /Ann saved/);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(storage.has('ns-vault'), false);
  assert.equal(storage.has('ns-checked'), false);
  assert.ok(![...storage.values()].join().includes('before the'), 'no message is written anywhere');
  assert.ok(!st.posted.includes('/api/days/challenge'), 'no daily keys that a closed tab would lose');
  assert.equal(leaves(page), false, 'closing the tab asks first');

  page.$('pass').value = 'too short';
  await page.$('choose').submit();
  assert.match(page.$('sign-note').textContent, /12 characters/);
  assert.equal(storage.has('ns-vault'), false);

  page.$('pass-show').onclick();
  assert.equal(page.$('pass').type, 'text');
  page.$('pass').value = PASS;
  const saving = page.$('choose').submit();
  st.queue.push(c.seal(key.publicKey, 'during'));
  await saving;
  assert.equal(page.$('pass').type, 'password');
  assert.equal(page.$('settings').open, true, 'so the recovery key is in view');
  page.$('backup').onclick();
  page.$('settings').open = false;
  page.$('settings').ontoggle();
  assert.equal(page.$('backup-box').hidden, true, 'closing it puts the key away');
  assert.equal(page.$('backup-key').textContent, '');
  assert.equal(page.$('choose').hidden, true);
  assert.match(page.$('sign-note').textContent, /saved/);
  for (const id of SAVED_ONLY.slice(0, 3)) assert.equal(page.$(id).hidden, false, id);
  assert.equal(leaves(page), true);
  await until(() => page.$('inbox').children.length === 2 && st.posted.includes('/api/days/challenge'));
  page.close();

  const { data } = await openVault(PASS, JSON.parse(storage.get('ns-vault')));
  assert.deepEqual(data.inbox.map((m) => m.text).sort(), ['before the passphrase', 'during']);
  assert.equal(data.contacts[0].name, 'Ann');
  assert.ok(data.days);
  const again = await openPage(storage, st.answer, '');
  again.$('unlock-pass').value = PASS;
  await again.$('unlock').submit();
  assert.equal(again.$('sign').textContent, c.callSign(key.publicKey));
  assert.equal(again.$('choose').hidden, true);
  again.close();
});

test('names stay out of reach until the call sign is saved', async () => {
  const st = station();
  const { page } = await press(new Map(), st);
  await until(() => !page.$('names').hidden);
  assert.equal(page.$('name-box').hidden, true);
  assert.equal(page.$('names-how').hidden, false);
  page.$('pass').value = PASS;
  await page.$('choose').submit();
  assert.equal(page.$('name-box').hidden, false);
  page.close();
});

test('a call sign the station did not list never asks for a reload that would lose it, and saving tries again', async () => {
  for (const code of [500, 429]) {
    let answer = code;
    const st = station({ list: () => answer });
    const { page } = await press(new Map(), st);
    assert.match(page.$('sign-note').textContent, /passphrase/);
    assert.doesNotMatch(page.$('sign-note').textContent, /Reload|is saved/);
    answer = 204;
    page.$('pass').value = PASS;
    await page.$('choose').submit();
    assert.match(page.$('sign-note').textContent, /is saved/);
    assert.equal(st.posted.filter((x) => x === '/api/keys').length, 2);
    page.close();
  }
});

test('a slow first listing does not write over the news that the call sign is saved', async () => {
  let release;
  const st = station();
  const page = await openPage(new Map(), (r) => (r.path === '/api/keys' && r.body && !release ? new Promise((done) => { release = () => done({ status: 500 }); }) : st.answer(r)), '');
  const made = page.$('make').onclick();
  page.$('pass').value = PASS;
  const saved = page.$('choose').submit();
  await until(() => page.$('choose').hidden && release);
  release();
  await Promise.all([made, saved]);
  assert.match(page.$('sign-note').textContent, /is saved/);
  page.close();
});

test('a full browser keeps the unsaved call sign working, and Delete forgets it without asking twice', async () => {
  const storage = new Map(), st = station();
  const { page } = await press(storage, st);
  storage.full = (k) => k === 'ns-vault';
  page.$('pass').value = PASS;
  await page.$('choose').submit();
  assert.match(page.$('sign-note').textContent, /couldn't save/);
  assert.equal(page.$('choose').hidden, false);
  assert.equal(leaves(page), false);
  page.$('burn').onclick();
  assert.equal(leaves(page), true);
  assert.equal(storage.has('ns-vault'), false);
  page.close();
});
