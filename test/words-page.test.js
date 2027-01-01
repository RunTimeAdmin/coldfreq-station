// Sending a freq by words, and opening one without a call sign.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/crypto.js';
import { packSlot } from '../src/feed.js';
import { openVault } from '../src/vault.js';
import { dayAt } from '../src/day-keys.js';
import { wordKeys } from '../src/words.js';
import { openPage } from './fake-page.js';

const SLOT = 30_000, DAY = 2880;
const PASS = 'four random words here';
const WORDS = 'copper lantern seven canoe owl';
const slotNow = () => Math.floor(Date.now() / SLOT);
const until = async (done, what) => { for (let i = 0; !done(); i++) { assert.ok(i < 500, `took too long: ${what}`); await new Promise((r) => setTimeout(r, 20)); } };
const buttons = (li) => li.children.filter((x) => x.tag === 'button');

// A station with these packets on air, as { slot, packet }.
const station = (aired, sent = []) => ({ path, since, body }) => {
  if (path === '/api/broadcasts') return { body: Buffer.concat(aired.filter((x) => x.slot > since).map((x) => packSlot(x.slot, [c.decoy(), x.packet]))) };
  if (path === '/api/keys') return { status: body ? 204 : 200, body: body ? null : c.keysFromSeed(c.newSeed()).publicKey };
  if (path === '/api/send') { sent.push(new Uint8Array(body)); return { status: 202 }; }
  return { status: 204 };
};

async function makeCallSign(page) {
  page.$('make').onclick();
  page.$('pass').value = PASS;
  await page.$('choose').submit();
}

test('someone with no call sign opens a freq from earlier today, and keeps it if they make one', async () => {
  const { publicKey } = await wordKeys(WORDS);
  const at = slotNow() - 2000;
  const sign = c.callSign(c.keysFromSeed(c.newSeed()).publicKey);
  const storage = new Map();
  const page = await openPage(storage, station([{ slot: at, packet: c.seal(publicKey, `Pier 4 at noon.\n\nAnswer me at ${sign}`) }, { slot: slotNow() - 1, packet: c.decoy() }]));
  await until(() => page.$('log').children.length, 'the first broadcasts');
  assert.equal(page.$('inbox').children.length, 0);

  page.$('given-words').value = 'copper lantern seven canoe owlet';
  await page.$('given').submit();
  assert.match(page.$('given-note').textContent, /"owlet"/);
  page.$('given-words').value = 'Copper, lantern, seven, canoe, owl';
  await page.$('given').submit();
  await until(() => page.$('inbox').children.length, 'the freq');
  assert.ok(page.requests.some((r) => r.path === '/api/broadcasts' && r.since <= slotNow() - DAY + 1), 'looks through the whole day');
  const li = page.$('inbox').children[0];
  assert.match(li.textContent, /Pier 4 at noon/);
  assert.match(li.textContent, /Anyone who had them/);
  assert.match(page.$('given-note').textContent, /open/);
  assert.equal(page.$('given-next').hidden, false);
  assert.ok(!page.requests.some((r) => JSON.stringify(r).includes('lantern')), 'the words stay here');

  buttons(li).find((b) => b.textContent === 'Answer').onclick();
  assert.equal(page.$('to').value, sign);

  await makeCallSign(page);
  const { data } = await openVault(PASS, JSON.parse(storage.get('ns-vault')));
  assert.equal(data.inbox.length, 1);
  assert.equal(data.inbox[0].words, true);
  assert.equal(page.$('inbox').children.length, 1);
  page.close();
});

test('a freq that airs after the words were typed opens too, and so does one locked with the day', async () => {
  const aired = [{ slot: slotNow() - 1, packet: c.decoy() }];
  const page = await openPage(new Map(), station(aired));
  page.$('given-words').value = WORDS;
  await page.$('given').submit();
  await until(() => page.$('log').children.length, 'the first broadcasts');
  await until(() => /Nothing yet/.test(page.$('given-note').textContent), 'the end of the day check');
  assert.equal(page.$('inbox').children.length, 0);
  aired.push({ slot: slotNow() + 1, packet: c.seal((await wordKeys(WORDS, dayAt((slotNow() + 1) * SLOT))).publicKey, 'Late one') });
  const real = Date.now;
  Date.now = () => real() + SLOT + 29_000; // on to a later slot, past the voice
  try { await until(() => /Late one/.test(page.$('inbox').textContent), 'the late freq'); } finally { Date.now = real; page.close(); }
});

test('sending by words shows five words that open it, and asks the station for the same things as any other freq', async () => {
  const sent = [];
  const page = await openPage(new Map(), station([{ slot: slotNow() - 1, packet: c.decoy() }], sent));
  await makeCallSign(page);
  const mine = page.$('sign').textContent;
  const asked = async () => {
    const from = page.requests.length;
    await page.$('send').submit();
    return page.requests.slice(from).map((r) => r.path).filter((p) => /keys|send/.test(p));
  };
  page.$('to').value = mine;
  page.$('text').value = 'Plain one';
  const plain = await asked(); // the first one also downloads the call sign list
  page.$('text').value = 'Plain two';
  const again = await asked();
  assert.deepEqual(plain, ['/api/keys/index', '/api/keys', '/api/send']);

  page.$('two-person-toggle').checked = true;
  page.$('two-person-toggle').onchange();
  page.$('by-words').checked = page.$('answer-too').checked = true;
  page.$('by-words').onchange();
  assert.equal(page.$('two-person-toggle').checked, false);
  assert.equal(page.$('to-row').hidden, true);
  const text = 'x'.repeat(c.TEXT_MAX - `\n\nAnswer me at ${mine}`.length);
  page.$('text').value = `${text}y`;
  await page.$('send').submit();
  assert.match(page.$('send-note').textContent, /too long/);
  page.$('text').value = text;
  assert.deepEqual(await asked(), again);
  assert.equal(page.$('hand-over').hidden, false);
  assert.equal(page.$('text').value, '');
  const words = page.$('hand-over-words').textContent;
  assert.equal(c.open((await wordKeys(words)).secretKey, sent.at(-1)).text, `${text}\n\nAnswer me at ${mine}`);

  page.$('text').value = 'Another';
  page.$('answer-too').checked = false;
  await page.$('send').submit();
  assert.notEqual(page.$('hand-over-words').textContent, words, 'new words every time');
  assert.equal(c.open((await wordKeys(page.$('hand-over-words').textContent)).secretKey, sent.at(-1)).text, 'Another');
  page.close();
});
