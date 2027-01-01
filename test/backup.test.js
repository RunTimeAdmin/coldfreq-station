import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/crypto.js';
import { makeBackup, openBackup } from '../src/backup.js';
import { seedText } from '../src/recovery.js';
import { newLock } from '../src/vault.js';
import { packSlot } from '../src/feed.js';
import { openPage } from './fake-page.js';

const PASS = 'four random words here';
const hex = (b) => Buffer.from(b).toString('hex');
const until = async (done) => { for (let i = 0; !done(); i++) { assert.ok(i < 400, 'took too long'); await new Promise((r) => setTimeout(r, 20)); } };
const friend = c.keysFromSeed(c.newSeed());
const friendSign = c.callSign(friend.publicKey);
const lock = await newLock(PASS);

test('a backup opens with its passphrase and shows nothing without it', async () => {
  const data = { seed: seedText(c.newSeed()), inbox: [{ slot: 5, id: 'aa', text: 'meet at noon 🚢', from: friendSign }], erased: [{ slot: 4, id: 'bb' }], contacts: [{ name: 'Ann', sign: friendSign, code: 'ab'.repeat(32), key: hex(friend.publicKey) }] };
  const file = makeBackup(lock, data);
  for (const secret of [data.seed, 'noon', 'Ann', friendSign]) assert.ok(!file.includes(secret));
  assert.deepEqual((await openBackup(PASS, file)).data, data);
  assert.equal(await openBackup('another passphrase', file), null);
  const damaged = JSON.parse(file);
  damaged.box = (damaged.box[0] === '0' ? '1' : '0') + damaged.box.slice(1);
  assert.equal(await openBackup(PASS, JSON.stringify(damaged)), null);
  for (const other of ['', 'hello', 'null', '5', '{}', '{"format":"x"}']) assert.equal(await openBackup(PASS, other), 'not a backup');
});

test('a made-up backup cannot slip in anything the page would not write', async () => {
  const open = async (data) => (await openBackup(PASS, makeBackup(lock, data)))?.data ?? null;
  const seed = seedText(c.newSeed());
  for (const bad of [null, 5, {}, { seed, inbox: [] }, { seed: 'x', inbox: [], erased: [], contacts: [] }, { seed: 5, inbox: [], erased: [], contacts: [] }]) assert.equal(await open(bad), null);
  const stranger = c.keysFromSeed(c.newSeed());
  const got = await open({
    seed,
    inbox: [null, { slot: 'x', id: 'a', text: 't' }, { slot: 1, id: 'a' }, { slot: 1, id: 'a', text: 'ok', from: 5, demo: true }],
    erased: [7, { slot: 2, id: 'e', more: 1 }],
    contacts: [null, { name: 'x', sign: 'nope' }, { name: 'Ann', sign: friendSign, key: hex(stranger.publicKey), code: 'zz' }, { name: 'ANN', sign: c.callSign(stranger.publicKey) }, { name: 'Two', sign: friendSign }],
    blocked: [null, { name: 'x', sign: 'nope', since: 1 }, { name: 'Eve', sign: friendSign, since: 'x' }, { name: 'Eve', sign: friendSign, since: 7, more: 1 }],
  });
  assert.deepEqual(got, { seed, inbox: [{ slot: 1, id: 'a', text: 'ok' }], erased: [{ slot: 2, id: 'e' }], contacts: [{ name: 'Ann', sign: friendSign }], blocked: [{ sign: friendSign, name: 'Eve', since: 7 }] });
});

test('saving on one device and restoring on another brings everything back', async () => {
  const seed = c.newSeed();
  const me = c.keysFromSeed(seed);
  const slot = Math.floor(Date.now() / 30_000);
  const gone = c.seal(me.publicKey, 'erased before the backup');
  const data = { seed: seedText(seed), inbox: [{ slot: slot - 9000, id: 'old', text: 'from last week' }], erased: [{ slot: slot - 50, id: hex(c.fingerprint(gone)) }], contacts: [{ name: 'Ann', sign: friendSign }] };
  const first = new Map([['ns-vault', makeBackup(lock, data)]]); // a vault with one more field
  const quiet = ({ path }) => (path === '/api/broadcasts' ? { body: new Uint8Array(0) } : { status: 204 });
  let blob;
  const make = URL.createObjectURL;
  URL.createObjectURL = (b) => { blob = b; return 'blob:x'; };
  try {
    const page = await openPage(first, quiet);
    const create = document.createElement;
    document.createElement = (tag) => Object.assign(create(tag), { click() { blob.name = this.download; } });
    page.$('unlock-pass').value = PASS;
    await page.$('unlock').submit();
    const later = globalThis.setTimeout;
    globalThis.setTimeout = (...args) => later(...args).unref(); // or the test waits a minute for the download link to be dropped
    page.$('save-backup').onclick();
    globalThis.setTimeout = later;
    assert.match(blob.name, /^coldfreq-backup-\d{4}-\d\d-\d\d\.json$/);
    page.close();
  } finally { URL.createObjectURL = make; }

  const second = new Map();
  const page = await openPage(second, ({ path, since }) => {
    if (path !== '/api/broadcasts') return { status: 204 };
    return { body: since < slot - 50 ? packSlot(slot - 50, [gone, c.seal(me.publicKey, 'missed')]) : new Uint8Array(0) };
  });
  page.$('backup-file').files = [blob];
  page.$('backup-pass').value = 'not the passphrase';
  await page.$('restore-file').submit();
  assert.match(page.$('sign-note').textContent, /didn't open the file/);
  assert.equal(second.has('ns-vault'), false);
  page.$('backup-pass').value = PASS;
  await page.$('restore-file').submit();
  assert.equal(page.$('sign').textContent, c.callSign(me.publicKey));
  assert.match(page.$('contacts').textContent, /Ann/);
  await until(() => page.$('inbox').children.length === 2);
  assert.match(page.$('inbox').textContent, /missed/);
  assert.match(page.$('inbox').textContent, /from last week/);
  assert.doesNotMatch(page.$('inbox').textContent, /erased before/);
  page.close();

  const again = await openPage(second, quiet);
  again.$('unlock-pass').value = PASS;
  await again.$('unlock').submit();
  assert.equal(again.$('sign').textContent, c.callSign(me.publicKey), 'the same passphrase unlocks it here');
  again.close();
});

test('a backup that does not fit, or a no, changes nothing', async () => {
  const text = makeBackup(lock, { seed: seedText(c.newSeed()), inbox: [], erased: [], contacts: [] });
  const quiet = ({ path }) => (path === '/api/broadcasts' ? { body: new Uint8Array(0) } : { status: 204 });
  const storage = new Map([['ns-vault', '{"salt":"00"}']]);
  const page = await openPage(storage, quiet);
  page.$('backup-file').files = [new Blob([text])];
  page.$('backup-pass').value = PASS;
  globalThis.confirm = () => false;
  await page.$('restore-file').submit();
  assert.equal(storage.get('ns-vault'), '{"salt":"00"}');
  globalThis.confirm = () => true;
  storage.full = (k) => k === 'ns-vault';
  await page.$('restore-file').submit();
  assert.equal(storage.get('ns-vault'), '{"salt":"00"}');
  assert.match(page.$('sign-note').textContent, /nothing was changed/);
  page.close();
});
