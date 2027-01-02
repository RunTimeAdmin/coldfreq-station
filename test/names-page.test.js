// Vanity names on the page: who a message says it's from, and what happens when a name moves.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/crypto.js';
import { packSlot } from '../src/feed.js';
import { packTable } from '../src/names.js';
import { makeSigner } from '../src/signer.js';
import { closeVault, newLock, openVault } from '../src/vault.js';
import { seedText } from '../src/recovery.js';
import { openPage } from './fake-page.js';

const PASS = 'four random words here';
const lock = await newLock(PASS);
const person = () => { const seed = c.newSeed(); const keys = c.keysFromSeed(seed); return { seed, ...keys, sign: c.callSign(keys.publicKey) }; };
const [me, owl, thief] = [person(), person(), person()];
const slotNow = () => Math.floor(Date.now() / 30_000);
const until = async (done) => { for (let i = 0; !done(); i++) { assert.ok(i < 400, 'took too long'); await new Promise((r) => setTimeout(r, 20)); } };
const browser = (contacts = []) => new Map([['ns-vault', JSON.stringify(closeVault(lock, { seed: seedText(me.seed), inbox: [], erased: [], contacts }))], ['ns-checked', String(slotNow() - 20)]]);
const signed = (from) => c.seal(me.publicKey, 'hoot', null, (body) => makeSigner(from.seed, from.publicKey, me.publicKey, slotNow(), body));
const station = (table, packet) => ({ path, since }) => {
  if (path === '/api/names') return table() ? { body: packTable(table()) } : { status: 404 };
  if (path === '/api/broadcasts') return { body: packet && since < slotNow() - 1 ? packSlot(slotNow() - 1, [packet]) : new Uint8Array(0) };
  return { status: 204 };
};
const unlock = async (page) => { page.$('unlock-pass').value = PASS; await page.$('unlock').submit(); };
const NIGHTOWL = (who) => [{ name: 'NIGHTOWL', key: who.publicKey }];

test('a signed message shows the name and call sign, and an unknown signer is checked again once the table has them', async () => {
  let table = NIGHTOWL(owl);
  const storage = browser();
  let page = await openPage(storage, station(() => table, signed(owl)));
  await unlock(page);
  await until(() => page.$('inbox').textContent.includes(`From NIGHTOWL, ${owl.sign}`));
  page.close();
  table = [];
  const other = browser();
  page = await openPage(other, station(() => table, signed(owl)));
  await unlock(page);
  await until(() => page.$('inbox').textContent.includes('hoot'));
  assert.match(page.$('inbox').textContent, /Not proven/);
  await until(() => other.has('ns-checked') && Number(other.get('ns-checked')) >= slotNow() - 1);
  page.close();
  const saved = (await openVault(PASS, JSON.parse(other.get('ns-vault')))).data.inbox;
  assert.equal(saved.length, 1);
  table = NIGHTOWL(owl);
  page = await openPage(other, station(() => table));
  await unlock(page);
  await until(() => page.$('inbox').textContent.includes('From NIGHTOWL'));
  page.close();
});

test('a name that moves is refused, whatever the contact is saved as', async () => {
  const storage = browser([{ name: 'Dave', sign: owl.sign }]);
  let page = await openPage(storage, station(() => NIGHTOWL(owl)));
  await unlock(page);
  page.$('to').value = 'nightowl';
  page.$('to').oninput();
  assert.ok(page.$('to-who').textContent.includes(owl.sign));
  page.close();
  page = await openPage(storage, station(() => NIGHTOWL(thief), signed(thief)));
  await unlock(page);
  await until(() => /Careful/.test(page.$('inbox').textContent));
  assert.match(page.$('inbox').textContent, /isn't your contact Dave/);
  page.$('to').value = 'nightowl';
  page.$('text').value = 'secret';
  await page.$('send').submit();
  assert.match(page.$('send-note').textContent, /Your contact Dave has a different call sign/);
  assert.ok(!page.requests.some((r) => r.path === '/api/send'));
  page.$('to2').value = 'nightowl';
  page.$('to2').oninput();
  assert.match(page.$('to2-who').textContent, /Dave/);
  page.close();
});

test('with only people I know on, a name counts once its owner is a contact, and someone who took the name does not', async () => {
  for (const [contacts, from, list] of [[[], owl, 'unknown-list'], [[{ name: 'Dave', sign: owl.sign }], owl, 'inbox'], [[{ name: 'Dave', sign: owl.sign }], thief, 'unknown-list']]) {
    const page = await openPage(browser(contacts).set('ns-only-known', 'true'), station(() => NIGHTOWL(from), signed(from)));
    await unlock(page);
    await until(() => page.$(list).textContent.includes(from.sign));
    assert.equal(page.$(list === 'inbox' ? 'unknown-list' : 'inbox').children.length, 0);
    page.close();
  }
});

test('a blocked name stays blocked by its call sign, whatever name it has', async () => {
  const storage = browser();
  const blocked = [{ sign: owl.sign, name: 'NIGHTOWL', since: slotNow() - 10 }];
  storage.set('ns-vault', JSON.stringify(closeVault(lock, { seed: seedText(me.seed), inbox: [], erased: [], contacts: [], blocked })));
  const before = storage.get('ns-vault');
  const page = await openPage(storage, station(() => [{ name: 'OTHER', key: owl.publicKey }], signed(owl)));
  await unlock(page);
  await until(() => storage.get('ns-vault') !== before && Number(storage.get('ns-checked')) >= slotNow() - 1);
  assert.equal(page.$('inbox').children.length, 0);
  page.close();
  const { erased } = (await openVault(PASS, JSON.parse(storage.get('ns-vault')))).data;
  assert.equal(erased.length, 1);
});

test('visitors are told about names before they have a call sign, but only on a station that has names', async () => {
  let page = await openPage(new Map(), station(() => []));
  await until(() => !page.$('names').hidden);
  assert.equal(page.$('names-link').hidden, false);
  assert.equal(page.$('names-how').hidden, false);
  assert.equal(page.$('name-box').hidden, true);
  page.close();
  page = await openPage(browser(), station(() => []));
  await unlock(page);
  await until(() => !page.$('name-box').hidden);
  assert.equal(page.$('names-how').hidden, true);
  page.$('names-link').onclick();
  assert.equal(page.$('name-box').open, true);
  page.close();
  page = await openPage(browser(), station(() => null));
  await unlock(page);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(page.$('names').hidden && page.$('names-link').hidden);
  page.close();
});

test('while there is no price the form says so, and it opens up once there is one', async () => {
  let tokens = null;
  const names = station(() => []);
  const page = await openPage(browser(), (r) => (r.path === '/api/names/status' ? { body: new TextEncoder().encode(JSON.stringify({ state: 'none', tokens })) } : names(r)), '');
  await unlock(page);
  await until(() => !page.$('name-box').hidden);
  page.$('name-box').open = true;
  page.$('name-box').ontoggle();
  await until(() => page.$('name-button').textContent === 'On hold');
  assert.ok(page.$('name-button').disabled);
  assert.match(page.$('name-price').textContent, /on hold/);
  tokens = 2_600_000;
  page.$('name-box').ontoggle();
  await until(() => page.$('name-button').textContent === 'Get the amount');
  assert.equal(page.$('name-button').disabled, false);
  page.$('name-box').open = false;
  page.$('name-box').ontoggle(); // stops its timer
  page.close();
});

test('the extension leaves out the payment, and still claims a name paid for on the website', async () => {
  let state = 'waiting';
  const names = station(() => []);
  const page = await openPage(browser(), (r) => (r.path === '/api/names/status' ? { body: new TextEncoder().encode(JSON.stringify({ state, units: 5, until: Date.now(), tokens: 5 })) } : names(r)));
  await unlock(page);
  await until(() => !page.$('name-box').hidden);
  const look = async () => { const before = page.requests.length; page.$('name-box').open = true; page.$('name-box').ontoggle(); await until(() => page.requests.length > before); await new Promise((r) => setTimeout(r, 50)); };
  await look();
  assert.deepEqual(['name-pay', 'name-paid', 'name-ask'].map((id) => page.$(id).hidden), [false, true, true]);
  assert.equal(page.$('name-amount').textContent + page.$('name-address').textContent, '');
  page.$('name-pick').value = 'NIGHTOWL';
  await page.$('name-form').submit();
  assert.ok(!page.requests.some((r) => /names\/(order|challenge)/.test(r.path)));
  state = 'paid';
  await look();
  assert.deepEqual(['name-pay', 'name-paid', 'name-ask'].map((id) => page.$(id).hidden), [true, false, false]);
  await page.$('name-form').submit();
  assert.ok(page.requests.some((r) => r.path === '/api/names/challenge'));
  page.$('name-box').open = false;
  page.$('name-box').ontoggle(); // stops its timer
  page.close();
});
