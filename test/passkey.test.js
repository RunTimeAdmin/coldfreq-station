// Face ID or a fingerprint opens the vault next to the passphrase, never in place of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { newSeed } from '../src/crypto.js';
import { recoveryKey } from '../src/recovery.js';
import { addPasskey } from '../src/passkey.js';
import { closeVault, newLock, openVault } from '../src/vault.js';
import { openPage } from './fake-page.js';

const PASS = 'four words of rubbish';
const answer = ({ path }) => ({ status: path === '/api/broadcasts' ? 200 : 204, body: path === '/api/broadcasts' ? new Uint8Array(0) : null });
const locked = await newLock(PASS);
const freshStorage = () => new Map([['ns-vault', JSON.stringify(closeVault(locked, { seed: recoveryKey(newSeed()), inbox: [], erased: [], contacts: [] }))]]);

const answerLate = {};
// A device with passkeys. Each one turns an input into its own secret.
const seen = (checked) => ({ authenticatorData: new Uint8Array(37).fill(checked ? 5 : 1, 32, 33).buffer });
function device({ secrets = true, checked = true, cancel = () => false } = {}) {
  const keys = new Map(), asked = [];
  const results = (id, prf) => ({ prf: { enabled: secrets, ...(secrets && { results: { first: new Uint8Array(createHmac('sha256', keys.get(id)).update(prf.eval.first).digest()).buffer } }) } });
  return { keys, asked, credentials: {
    async create({ publicKey }) {
      asked.push(publicKey);
      if (cancel('create')) throw new Error('NotAllowedError');
      const rawId = new Uint8Array(randomBytes(16));
      keys.set(Buffer.from(rawId).toString('hex'), randomBytes(32));
      return { rawId: rawId.buffer, getClientExtensionResults: () => ({ prf: { enabled: secrets } }) };
    },
    async get({ publicKey, signal }) {
      asked.push(publicKey);
      const id = Buffer.from(publicKey.allowCredentials[0].id).toString('hex');
      if (cancel('get') === 'hang') return new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('AbortError'))));
      if (cancel('get') === 'wait') await new Promise((go) => { answerLate.go = go; });
      if (cancel('get') === true || !keys.has(id)) throw new Error('NotAllowedError');
      return { response: seen(checked), getClientExtensionResults: () => results(id, publicKey.extensions.prf) };
    },
  } };
}

async function open(storage, phone, here = '') {
  globalThis.PublicKeyCredential = phone && { isUserVerifyingPlatformAuthenticatorAvailable: async () => true };
  const page = await openPage(storage, answer, here);
  if (phone) navigator.credentials = phone.credentials;
  await new Promise((r) => setTimeout(r, 20));
  return page;
}
async function unlock(page, pass = PASS) { page.$('unlock-pass').value = pass; await page.$('unlock').submit(); }
async function turnOn(page) { page.$('passkey').onclick(); await page.$('passkey-button').onclick(); }

test('off until turned on, then a face opens the same call sign and the passphrase still does', async () => {
  const storage = freshStorage(), phone = device();
  let page = await open(storage, phone);
  assert.equal(page.$('unlock-passkey').hidden, true);
  assert.equal(page.$('passkey').hidden, true, 'not while locked');
  await unlock(page);
  const sign = page.$('sign').textContent;
  assert.equal(page.$('passkey').hidden, false);
  assert.equal(phone.asked.length, 0);
  const before = page.requests.length;
  await turnOn(page);
  assert.match(page.$('sign-note').textContent, /^Done/);
  assert.equal(phone.asked.length, 2, 'made, then proven to work');
  assert.ok(!JSON.stringify(phone.asked.map((x) => x.user)).includes(sign.slice(0, 4)), 'the call sign stays out of the password list');
  assert.ok(!page.requests.slice(before).some((r) => r.body), 'the station hears nothing');
  const saved = storage.get('ns-passkey');
  assert.ok(!saved.includes(Buffer.from(locked.key).toString('hex')), 'the vault key is not in the clear');
  page.close();

  page = await open(storage, phone);
  assert.equal(page.$('unlock-passkey').hidden, false);
  await page.$('unlock-passkey').onclick();
  assert.equal(page.$('sign').textContent, sign);
  assert.equal(page.$('has-sign').hidden, false);
  page.close();

  page = await open(storage, null);
  await unlock(page);
  assert.equal(page.$('sign').textContent, sign);
  page.$('passkey').onclick();
  assert.equal(storage.has('ns-passkey'), false, 'and it turns off again');
  page.close();
});

test('someone who cancels, or a passkey that is gone, changes nothing', async () => {
  const storage = freshStorage();
  let no = 'create';
  const phone = device({ cancel: (what) => what === no });
  let page = await open(storage, phone);
  await unlock(page);
  await turnOn(page);
  assert.match(page.$('sign-note').textContent, /Nothing was changed/);
  assert.equal(storage.has('ns-passkey'), false);
  no = 'get';
  await page.$('passkey-button').onclick();
  assert.match(page.$('sign-note').textContent, /Check it and finish/);
  assert.equal(storage.has('ns-passkey'), false, 'not before it is proven to work');
  no = '';
  await page.$('passkey-button').onclick();
  assert.ok(storage.has('ns-passkey'));
  assert.equal(phone.keys.size, 1, 'the second press carries on with the same one');
  page.close();

  phone.keys.clear();
  page = await open(storage, phone);
  await page.$('unlock-passkey').onclick();
  assert.match(page.$('sign-note').textContent, /type your passphrase/);
  assert.equal(page.$('locked').hidden, false);
  assert.equal(page.$('unlock-button').disabled, false);
  await unlock(page);
  assert.equal(page.$('has-sign').hidden, false);
  page.close();
});

test('an answer that is not 32 real bytes never locks anything', async () => {
  let first;
  Object.defineProperty(globalThis, 'navigator', { value: { credentials: { get: async () => ({ response: seen(true), getClientExtensionResults: () => ({ prf: { results: { first } } }) }) } }, configurable: true, writable: true });
  const ask = (x) => { first = x; return addPasskey({ id: 'aa', input: '00'.repeat(32) }, locked); };
  for (const bad of [undefined, null, '', 'q83vEjRWeJA=', 32, {}, { 0: 1 }, [1, 2], new ArrayBuffer(0), new ArrayBuffer(4), new ArrayBuffer(32), Array(32).fill('7'), [...randomBytes(31), 256], new Uint8Array(64).map((_, i) => i)]) {
    assert.equal(await ask(bad), null, String(bad));
  }
  assert.ok(await ask(new Uint8Array(randomBytes(32))));
  assert.ok(await ask(new Uint8Array(randomBytes(32)).buffer));
  assert.ok(await ask([...randomBytes(32)]), 'the way 1Password sends it');
});

test('a prompt that hangs does not block the passphrase', async () => {
  const storage = freshStorage();
  let hang = false;
  const phone = device({ cancel: (what) => what === 'get' && hang && 'hang' });
  let page = await open(storage, phone);
  await unlock(page);
  await turnOn(page);
  page.close();
  hang = true;
  page = await open(storage, phone);
  const stuck = page.$('unlock-passkey').onclick();
  assert.equal(page.$('unlock-button').disabled, false);
  await unlock(page);
  await stuck;
  assert.equal(page.$('has-sign').hidden, false);
  assert.doesNotMatch(page.$('sign-note').textContent, /didn't unlock/);
  page.close();
});

test('a late answer does not bring back the old call sign after a restore', async () => {
  const storage = freshStorage();
  let wait = false;
  const phone = device({ cancel: (what) => what === 'get' && wait && 'wait' });
  let page = await open(storage, phone);
  await unlock(page);
  const old = page.$('sign').textContent;
  await turnOn(page);
  page.close();
  wait = true;
  page = await open(storage, phone);
  const late = page.$('unlock-passkey').onclick();
  page.$('seed').value = recoveryKey(newSeed());
  page.$('restore').onsubmit({ preventDefault() {} });
  page.$('pass').value = 'another four word phrase';
  await page.$('choose').submit();
  const restored = page.$('sign').textContent;
  assert.notEqual(restored, old);
  answerLate.go();
  await late;
  assert.equal(page.$('sign').textContent, restored);
  assert.equal(storage.has('ns-passkey'), false, 'the old one goes with its call sign');
  page.close();
  assert.ok(await openVault('another four word phrase', JSON.parse(storage.get('ns-vault'))));
});

test('a full browser says so, and a passkey that keeps failing is dropped', async () => {
  const storage = freshStorage();
  let no = false;
  const phone = device({ cancel: (what) => what === 'get' && no });
  const page = await open(storage, phone);
  await unlock(page);
  storage.full = (k) => k === 'ns-passkey';
  await turnOn(page);
  assert.match(page.$('sign-note').textContent, /out of space/);
  storage.full = undefined;
  no = true;
  for (let i = 0; i < 3; i++) await page.$('passkey-button').onclick();
  assert.match(page.$('sign-note').textContent, /Nothing was changed/);
  no = false;
  await page.$('passkey-button').onclick();
  assert.equal(phone.keys.size, 2, 'starts again with a new one');
  assert.ok(storage.has('ns-passkey'));
  page.close();
});

test('a device that makes no secret, or does not check who is there, is told so and changes nothing', async () => {
  for (const kind of [{ secrets: false }, { checked: false }]) {
    const storage = freshStorage();
    const page = await open(storage, device(kind));
    await unlock(page);
    await turnOn(page);
    assert.match(page.$('sign-note').textContent, /can't unlock ColdFreq that way/);
    assert.equal(storage.has('ns-passkey'), false);
    page.close();
  }
});

test('a new passphrase turns it off, and Delete forgets it', async () => {
  const storage = freshStorage(), phone = device();
  let page = await open(storage, phone);
  await unlock(page);
  await turnOn(page);
  const old = storage.get('ns-passkey');
  page.$('old-pass').value = PASS;
  page.$('new-pass').value = page.$('new-pass-again').value = 'another four word phrase';
  await page.$('change').submit();
  assert.match(page.$('sign-note').textContent, /turn them on again/);
  assert.equal(storage.has('ns-passkey'), false);
  page.close();

  storage.set('ns-passkey', old); // left behind some other way
  page = await open(storage, phone);
  assert.equal(page.$('unlock-passkey').hidden, true);
  await unlock(page, 'another four word phrase');
  await turnOn(page);
  assert.ok(storage.has('ns-passkey'));
  page.$('burn').onclick();
  assert.equal(storage.has('ns-passkey'), false);
  page.close();
});

test('a passkey only opens the call sign it was made for', async () => {
  const storage = freshStorage(), phone = device();
  let page = await open(storage, phone);
  await unlock(page);
  await turnOn(page);
  page.close();
  const saved = JSON.parse(storage.get('ns-passkey'));
  phone.keys.set(saved.id, randomBytes(32));
  page = await open(storage, phone);
  await page.$('unlock-passkey').onclick();
  assert.equal(page.$('has-sign').hidden, true);
  assert.ok(await openVault(PASS, JSON.parse(storage.get('ns-vault'))), 'the vault is untouched');
  page.close();
});

test('not offered where there is no face or finger reader, or in the extension', async () => {
  for (const [phone, here] of [[null, ''], [device(), 'https://station.test']]) {
    const page = await open(freshStorage(), phone, here);
    await unlock(page);
    assert.equal(page.$('passkey').hidden, true);
    page.close();
  }
});
