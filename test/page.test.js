// What a dishonest station can learn from the page's requests. The page has to act the same whether or not a packet was ours.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/crypto.js';
import { packSlot } from '../src/feed.js';
import { closeVault, newLock, openVault } from '../src/vault.js';
import { openPage } from './fake-page.js';

const PASS = 'four random words here';
const seed = c.newSeed();
const me = c.keysFromSeed(seed);
const lock = await newLock(PASS);
const stranger = () => c.keysFromSeed(c.newSeed()).publicKey;
const seedText = c.toBase32(Uint8Array.of(...seed, 0), 52).match(/.{4}/g).join('-');
const slotNow = () => Math.floor(Date.now() / 30_000);
const until = async (done) => { for (let i = 0; !done(); i++) { assert.ok(i < 500, 'took too long'); await new Promise((r) => setTimeout(r, 20)); } };
const quiet = ({ path }) => (path === '/api/broadcasts' ? { body: new Uint8Array(0) } : { status: 204 });

function browser() {
  const away = slotNow() - 200;
  return Object.assign(new Map([
    ['ns-vault', JSON.stringify(closeVault(lock, { seed: seedText, inbox: [], erased: [], contacts: [] }))],
    ['ns-checked', String(away)],
  ]), { away });
}

async function unlock(page) {
  page.$('unlock-pass').value = PASS;
  await page.$('unlock').submit();
}

// The first slot asked for after unlocking.
async function asksFrom(storage) {
  const page = await openPage(storage, quiet);
  await unlock(page);
  const from = page.requests.findIndex((r) => r.path === '/api/keys');
  const next = () => page.requests.slice(from).find((r) => r.path === '/api/broadcasts');
  await until(next);
  page.close();
  return next().since;
}

test('closing the page during a catch-up does not show which packet was ours', async () => {
  for (const key of [me.publicKey, stranger()]) {
    const storage = browser();
    const { away } = storage;
    let unlocked = false;
    const page = await openPage(storage, ({ path, since }) => {
      if (path === '/api/keys') unlocked = true;
      if (path !== '/api/broadcasts') return { status: 204 };
      if (!unlocked || since < away) return { body: new Uint8Array(0) };
      if (since >= away + 10) return new Promise(() => {}); // holds the page here until it's closed
      return { body: packSlot(since + 1, [since + 1 === away + 5 ? c.seal(key, 'hi') : c.decoy()]) };
    });
    await unlock(page);
    await until(() => page.requests.some((r) => r.since === away + 10));
    page.close();
    assert.equal(await asksFrom(storage), away);
  }
});

test('after a worker fails the page does the work itself, then tries new ones, which get the key', async (t) => {
  const storage = browser();
  const { away } = storage;
  const real = performance.now.bind(performance);
  let ahead = 0, made = 0, opened = 0;
  t.mock.method(performance, 'now', () => real() + ahead);
  class FakeWorker {
    constructor() { made++; }
    terminate() {}
    postMessage(data) {
      if (data.type === 'key') this.key = data.secretKey.slice();
      if (data.type !== 'open') return;
      if (!ahead) return void setTimeout(() => this.onerror()); // all of them, one after another
      assert.ok(this.key, 'it was started with the key');
      opened++;
      setTimeout(() => this.onmessage({ data: { id: data.id, results: data.packets.map((p) => c.open(this.key, p)) } }));
    }
  }
  let before;
  const page = await openPage(storage, ({ path, since }) => {
    if (path !== '/api/broadcasts') return { status: 204 };
    if (since < away || since >= slotNow()) return { body: new Uint8Array(0) };
    if (since === away + 4) { before = made; ahead = 61_000; }
    return { body: packSlot(since >= away + 8 ? slotNow() : since + 1, [[2, 7].includes(since + 1 - away) ? c.seal(me.publicKey, `hi ${since + 1 - away}`) : c.decoy(), c.decoy()]) };
  }, undefined, FakeWorker);
  await unlock(page);
  await until(() => Number(storage.get('ns-checked')) > away + 8);
  page.close();
  assert.ok(before > 0 && made === 2 * before, 'none were started during the pause, and a full set after it');
  assert.ok(opened > 0);
  const { data } = await openVault(PASS, JSON.parse(storage.get('ns-vault')));
  assert.deepEqual(data.inbox.map((m) => m.text).sort(), ['hi 2', 'hi 7']);
});

test('a saved call sign that cannot be read is not blamed on memory', async () => {
  const storage = browser();
  storage.set('ns-vault', JSON.stringify(closeVault(lock, { seed: 'not a key', inbox: [], erased: [], contacts: [] })));
  const before = storage.get('ns-vault');
  const page = await openPage(storage, quiet);
  await unlock(page);
  page.close();
  assert.match(page.$('sign-note').textContent, /couldn't be read/);
  assert.equal(page.$('has-sign').hidden, true);
  assert.equal(storage.get('ns-vault'), before);
});

test('a finished catch-up keeps the message and is not repeated', async () => {
  const storage = browser();
  const { away } = storage;
  const page = await openPage(storage, ({ path, since }) => {
    if (path !== '/api/broadcasts') return { status: 204 };
    return { body: since < away + 5 && since >= away ? packSlot(away + 5, [c.seal(me.publicKey, 'hi')]) : since < slotNow() && since >= away + 5 ? packSlot(slotNow(), [c.decoy()]) : new Uint8Array(0) };
  });
  await unlock(page);
  await until(() => Number(storage.get('ns-checked')) > away);
  page.close();
  assert.ok(Number(storage.get('ns-checked')) >= slotNow() - 1);
  const { data } = await openVault(PASS, JSON.parse(storage.get('ns-vault')));
  assert.deepEqual(data.inbox.map((m) => m.text), ['hi']);
});

test('a message that could not be saved is looked for again from the start of the day, not from its own slot', async () => {
  const storage = browser();
  const { away } = storage;
  storage.full = (key) => key === 'ns-vault';
  const page = await openPage(storage, ({ path, since }) => {
    if (path !== '/api/broadcasts') return { status: 204 };
    return { body: since >= away && since < slotNow() ? packSlot(slotNow(), [c.seal(me.publicKey, 'hi')]) : new Uint8Array(0) };
  });
  await unlock(page);
  await until(() => page.$('sign-note').textContent.includes('out of space'));
  await until(() => !storage.has('ns-checked'));
  page.close();
  assert.ok(await asksFrom(storage) <= slotNow() - 2879);
});

test('a contact that could not be saved says nothing about later packets', async () => {
  for (const key of [me.publicKey, stranger()]) {
    const storage = browser();
    let packet = null;
    const page = await openPage(storage, ({ path, since }) => {
      if (path !== '/api/broadcasts') return { status: 204 };
      return { body: since < slotNow() ? packSlot(slotNow(), [packet ?? c.decoy()]) : new Uint8Array(0) };
    });
    storage.full = (name) => name === 'ns-vault';
    packet = c.seal(key, 'hi');
    await unlock(page);
    page.$('to').value = c.callSign(other);
    page.$('name').value = 'Bob';
    page.$('save-contact').submit();
    assert.match(page.$('send-note').textContent, /out of space/);
    storage.full = null;
    await until(() => Number(storage.get('ns-checked')) >= slotNow() - 1);
    page.close();
  }
});

const [ann, bob] = [c.keysFromSeed(c.newSeed()), c.keysFromSeed(c.newSeed())];
const other = stranger();

// Sends a two-person message. Each round says which key the station hides and what it answers to each packet.
async function twoPerson(rounds) {
  let round, posts;
  const page = await openPage(new Map(), ({ path, body }) => {
    if (path === '/api/keys') return { body: Buffer.concat([ann.publicKey, bob.publicKey, other].filter((k) => k !== round.hide)) };
    if (path === '/api/send') {
      const status = round.answers[posts.push(body) - 1];
      if (!status) throw new Error('no connection');
      return { status };
    }
    return quiet({ path });
  });
  Object.assign(page.$('two-person-toggle'), { checked: true });
  page.$('to').value = c.callSign(ann.publicKey);
  page.$('to2').value = c.callSign(bob.publicKey);
  page.$('text').value = 'meet at noon';
  const seen = [];
  for (round of rounds) {
    posts = [];
    await page.$('send').submit();
    seen.push({ posts, answers: round.answers, note: page.$('send-note').textContent });
  }
  page.close();
  return seen;
}
const got = (seen, who) => seen.flatMap((r) => r.posts.filter((p, i) => r.answers[i] === 202 && c.open(who.secretKey, p))).length;

test('hiding a name and refusing packets does not show who a two-person message is for', async () => {
  for (const answers of [[[500], [500], [202, 202]], [[202, 500], [500], [202, 202]]]) {
    const shapes = [];
    for (const hide of [other, ann.publicKey, bob.publicKey]) {
      const seen = await twoPerson(answers.map((a, i) => ({ answers: a, hide: i === 1 ? hide : null })));
      const ids = seen.flatMap((r) => r.posts).map((p) => String(c.fingerprint(p)));
      shapes.push({ counts: seen.map((r) => r.posts.length), repeats: ids.length - new Set(ids).size });
      assert.match(seen.at(-1).note, /locked into 2 packets/);
      assert.ok(got(seen, ann) && got(seen, bob), 'both halves still arrive');
    }
    assert.deepEqual(shapes[1], shapes[0]);
    assert.deepEqual(shapes[2], shapes[0]);
    assert.equal(shapes[0].repeats, 0);
  }
});

test('a half that got through is not sent again, and a missing name is reported', async () => {
  const done = await twoPerson([{ answers: [202, 429] }, { answers: [202, 202] }]);
  assert.deepEqual([got(done, ann), got(done, bob)], [1, 1]);
  assert.match(done[0].note, /One half is already on its way/);
  // null is a dropped connection.
  for (const bad of [500, null]) {
    const cut = await twoPerson([{ answers: [bad] }, { answers: [202, bad] }, { answers: [202, bad] }]);
    assert.match(cut[0].note, /^That didn't reach the station/);
    assert.match(cut[1].note, /^One half is on its way, but the other didn't reach/);
    assert.match(cut[2].note, /locked into 2 packets/, 'only filler was lost');
    assert.deepEqual([got(cut, ann), got(cut, bob)], [1, 1]);
  }
  // With one send left at a time, the half that's missing has to be the one that uses it.
  const slow = await twoPerson([{ answers: [202, 503] }, { answers: [202, 503] }]);
  assert.deepEqual([got(slow, ann), got(slow, bob)], [1, 1]);
  assert.match(slow[1].note, /locked into 2 packets/);
  const missing = await twoPerson([{ answers: [202, 202], hide: bob.publicKey }]);
  assert.deepEqual([got(missing, ann), got(missing, bob)], [0, 0]);
  assert.match(missing[0].note, /isn't on the station's list/);
});

test('a message to a hidden name takes as long to send as one to a listed name', async () => {
  const taken = { listed: [], hidden: [] };
  let hide, listAt;
  const page = await openPage(new Map(), ({ path }) => {
    if (path === '/api/keys') {
      const body = Buffer.concat([other, hide ? stranger() : ann.publicKey]);
      listAt = performance.now();
      return { body };
    }
    if (path === '/api/send') { taken[hide ? 'hidden' : 'listed'].push(performance.now() - listAt); return { status: 202 }; }
    return quiet({ path });
  });
  page.$('to').value = c.callSign(ann.publicKey);
  for (let i = 0; i < 120; i++) {
    hide = i % 2 === 1;
    page.$('text').value = 'hello';
    await page.$('send').submit();
  }
  page.close();
  const quick = (list) => list.slice(10).sort((a, b) => a - b)[5]; // the slower ones say more about this computer than the page
  const ratio = quick(taken.listed) / quick(taken.hidden);
  assert.ok(ratio > 0.62 && ratio < 1.6, `listed ${quick(taken.listed).toFixed(1)} ms, hidden ${quick(taken.hidden).toFixed(1)} ms`);
});

test('the page takes every block of the key list that changed, whoever the message is for', async () => {
  const blocks = [[other], [ann.publicKey], [bob.publicKey], [stranger()], [stranger()], [stranger()]].map((keys) => Buffer.concat(keys));
  const tag = (i) => Buffer.from(c.fingerprint(blocks[i])).subarray(0, 16);
  const asked = [];
  for (const to of [ann.publicKey, bob.publicKey, stranger()]) {
    const change = blocks[4];
    const sentPackets = [];
    const page = await openPage(new Map(), ({ path, block, body }) => {
      if (path === '/api/keys/index') return { index: true, body: Buffer.concat(blocks.map((_, i) => tag(i))) };
      if (path === '/api/keys') return { body: blocks[block] };
      if (path === '/api/send') { sentPackets.push(body); return { status: 202 }; }
      return quiet({ path });
    });
    const send = async () => {
      const from = page.requests.length;
      page.$('to').value = c.callSign(to);
      page.$('text').value = 'hello';
      await page.$('send').submit();
      return page.requests.slice(from).filter((r) => r.path === '/api/keys').map((r) => r.block);
    };
    const first = await send();
    const second = await send();
    blocks[4] = Buffer.from(stranger());
    asked.push([first, second, await send()]);
    blocks[4] = change;
    page.close();
    assert.equal(sentPackets.length, 3);
    for (const who of [ann, bob]) assert.equal(sentPackets.filter((p) => c.open(who.secretKey, p)).length, who.publicKey === to ? 3 : 0);
  }
  assert.deepEqual(asked[0], [[0, 1, 2, 3, 4, 5], [], [4]]);
  assert.deepEqual(asked[1], asked[0]);
  assert.deepEqual(asked[2], asked[0], 'a name that is not listed');
});

test('the page says how many packets the slot had', async () => {
  const page = await openPage(new Map(), ({ path, since }) => {
    if (path !== '/api/broadcasts') return { status: 204 };
    return { body: since < slotNow() ? packSlot(slotNow(), Array.from({ length: 10 }, c.decoy)) : new Uint8Array(0) };
  });
  await until(() => page.$('scan-stat').textContent === '10 PKTS / SLOT');
  page.close();
});
