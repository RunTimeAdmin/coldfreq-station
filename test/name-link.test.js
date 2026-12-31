// Links with a vanity name in them, and the QR code for a link.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as c from '../src/crypto.js';
import { packTable } from '../src/names.js';
import { qrCode } from '../src/qr.js';
import { openPage } from './fake-page.js';

const until = async (done) => { for (let i = 0; !done(); i++) { assert.ok(i < 400, 'took too long'); await new Promise((r) => setTimeout(r, 20)); } };
const owl = c.keysFromSeed(c.newSeed());
const sign = c.callSign(owl.publicKey);
const follow = (page, hash) => { location.hash = hash; page.fire('hashchange'); };
const station = (names, sent = []) => ({ path, body }) => {
  if (path === '/api/names') return names ? { body: packTable(names) } : { status: 404 };
  if (path === '/api/broadcasts') return { body: new Uint8Array(0) };
  if (path === '/api/send') { sent.push(new Uint8Array(body)); return { status: 202 }; }
  return path.startsWith('/api/keys') ? { body: new Uint8Array(0) } : { status: 204 };
};

test('a name link opens the send box, and someone with no call sign can write to that name', async () => {
  const sent = [];
  const page = await openPage(new Map(), station([{ name: 'NIGHTOWL', key: owl.publicKey }], sent));
  page.$('by-words').checked = true;
  page.$('by-words').onchange();
  follow(page, '#to=nightowl');
  assert.ok(page.$('main').classList.contains('direct'));
  assert.equal(page.$('send-title').textContent, 'Send a freq to NIGHTOWL');
  assert.ok(!page.$('by-words').checked, 'it goes to the name, not by words');
  await until(() => page.$('to-who').textContent.includes(sign));
  page.$('text').value = 'a question for you';
  await page.$('send').submit();
  assert.equal(sent.length, 1);
  assert.match(String(c.open(owl.secretKey, sent[0]).text), /a question for you/);
  assert.ok(page.requests.every((r) => !JSON.stringify([r.path, r.since]).toUpperCase().includes('NIGHTOWL')), 'the station is never told the name');
  follow(page, '#sign-title');
  assert.ok(!page.$('main').classList.contains('direct'), 'the top bar still works');
  follow(page, '#to=NIGHTOWL');
  page.$('direct-all').onclick();
  assert.ok(!page.$('main').classList.contains('direct'));
  assert.equal(page.$('send-title').textContent, 'Transmit');
  page.close();
});

test('a name nobody has sends nothing and says so', async () => {
  for (const names of [[], null]) {
    const sent = [];
    const page = await openPage(new Map(), station(names, sent));
    follow(page, '#to=NOBODYHERE');
    await until(() => /Nobody on this station has the name NOBODYHERE/.test(page.$('send-note').textContent));
    page.$('text').value = 'hello';
    await page.$('send').submit();
    assert.equal(sent.length, 0);
    assert.match(page.$('send-note').textContent, /Nobody on this station/);
    follow(page, '#to=<img src=x>');
    assert.ok(!page.$('main').classList.contains('direct'), 'a damaged link leaves the simple view');
    assert.equal(page.$('to').value, '');
    page.close();
  }
});

// Compared square by square with the QR code maker inside npm (qrcode-terminal), for sizes 1 to 6, when this was written.
test('QR codes stay the same, and text that is too long gets none', () => {
  const print = (text) => createHash('sha256').update(qrCode(text).map((row) => row.map(Number).join('')).join('\n')).digest('hex').slice(0, 16);
  assert.equal(qrCode('https://coldfreq.com/#to=NIGHTOWL').length, 29);
  assert.deepEqual([print('https://coldfreq.com/#to=NIGHTOWL'), print('https://coldfreq.com/#to=Y94X-T6P6-T75P-Z2ME-ZFTG'), print('x'.repeat(106))], ['74c8b2a31888689c', 'b72ba8a4ab8b04fc', '536f804ac066bd50']);
  assert.equal(qrCode('x'.repeat(107)), null);
});
