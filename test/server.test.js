import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PER_SLOT, PER_SLOT_BUSY, createServer, createStation, parseHosts, usableKey } from '../server.js';
import * as c from '../src/crypto.js';
import { isOurs, readStation, theirPages } from '../pages.js';
import { readFeed } from '../src/feed.js';

const ann = c.keysFromSeed(c.newSeed());
const read = (s, since = 0) => readFeed(s.feed(since));
const texts = ({ packets }) => packets.map((p) => c.open(ann.secretKey, p)?.text).filter((t) => t !== undefined);

test('every slot airs the same number of packets, and a queued message airs once', () => {
  const s = createStation(':memory:', () => false);
  s.air(1);
  const p = c.seal(ann.publicKey, 'meet at noon');
  assert.equal(s.send(p), 202);
  s.air(2); s.air(2); s.air(3);
  const got = read(s);
  assert.deepEqual(got.map((r) => [r.slot, r.packets.length]), [[1, PER_SLOT], [2, PER_SLOT], [3, PER_SLOT]]);
  assert.deepEqual(got.map(texts), [[], ['meet at noon'], []]);
  assert.equal(s.feed(0).length, s.feedSize(0));
  assert.equal(s.send(p), 409, 'an aired packet cannot be replayed');
  s.close();
});

test('the queue has a limit, resending does not use a second place, and old packets go', () => {
  const s = createStation(':memory:', () => false);
  const p = c.seal(ann.publicKey, 'once');
  s.send(p); s.send(p);
  s.air(1); s.air(2);
  assert.deepEqual(read(s).flatMap(texts), ['once']);
  for (let i = 0; i < 500; i++) { const x = p.slice(); new DataView(x.buffer).setUint32(0, i); assert.equal(s.send(x), 202); }
  assert.equal(s.send(c.decoy()), 503);
  s.air(5000);
  assert.equal(s.waiting(), 500 - PER_SLOT_BUSY);
  assert.deepEqual(read(s).map((r) => r.slot), [5000]);
  s.close();
});

test('the wait is a rough step that only changes every ten slots', async () => {
  const s = createStation(':memory:', () => true); // nothing queued airs, so the queue only grows
  const fill = (n) => { while (s.waiting() < n) s.send(c.decoy()); };
  assert.equal(s.wait(), 0);
  fill(24); s.air(1);
  assert.equal(s.wait(), 0);
  fill(25);
  for (let slot = 2; slot < 10; slot++) s.air(slot);
  assert.equal(s.wait(), 0, 'nobody can watch the queue cross a step');
  s.air(10);
  assert.equal(s.wait(), 10);
  fill(99); s.air(20); assert.equal(s.wait(), 10);
  fill(199); s.air(30); assert.equal(s.wait(), 10);
  fill(200); s.air(40); assert.equal(s.wait(), 30);
  const server = createServer(s, { proxies: new Set() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/broadcasts?since=40`);
  assert.equal(res.headers.get('X-Station-Wait'), '30');
  server.close();
  s.close();
});

test('slots only grow while people are told there is a wait, and shrink again after', () => {
  const s = createStation(':memory:', () => false);
  const sizes = (since) => read(s, since).map((r) => r.packets.length);
  s.air(1);
  for (let i = 0; i < 60; i++) s.send(c.decoy());
  for (let slot = 2; slot <= 6; slot++) s.air(slot);
  assert.deepEqual(sizes(0), Array(6).fill(PER_SLOT), 'a queue nobody has been told about changes nothing');
  for (let slot = 7; slot <= 21; slot++) s.air(slot);
  assert.equal(s.waiting(), 0);
  assert.deepEqual(sizes(6), Array(15).fill(PER_SLOT), 'nor does one that was gone by the next look');
  s.close();
  const busy = createStation(':memory:', () => false);
  for (let i = 0; i < 40; i++) busy.send(c.decoy());
  for (let slot = 10; slot <= 21; slot++) busy.air(slot);
  assert.equal(busy.waiting(), 0);
  // Empty from the fourth slot on, but the size gives that away only at the next look.
  assert.deepEqual(read(busy).map((r) => r.packets.length), [...Array(10).fill(PER_SLOT_BUSY), PER_SLOT, PER_SLOT]);
  busy.close();
});

test('a page of old broadcasts stays the same size when slots grow, and none are lost', () => {
  const s = createStation(':memory:', () => true); // nothing queued airs, so the station stays busy
  for (let slot = 1; slot <= 40; slot++) s.air(slot);
  for (let i = 0; i < 30; i++) s.send(c.decoy());
  for (let slot = 41; slot <= 120; slot++) s.air(slot);
  const got = [];
  for (let since = 0; ;) {
    const page = read(s, since);
    assert.equal(s.feed(since).length, s.feedSize(since));
    if (!page.length) break;
    assert.ok(page.reduce((n, r) => n + r.packets.length, 0) <= 250);
    got.push(...page.map((r) => r.slot));
    since = got.at(-1);
  }
  assert.deepEqual(got, Array.from({ length: 120 }, (_, i) => i + 1));
  s.close();
});

test('recent broadcasts come from memory, and a new one shows up at once', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'station-')), 'station.db');
  const s = createStation(path);
  for (let slot = 1; slot <= 30; slot++) s.air(slot);
  const slotsAfter = (since) => read(s, since).map((x) => x.slot);
  assert.deepEqual(slotsAfter(29), [30]);
  assert.equal(s.feed(29), s.feed(29)); // the same bytes, not a second copy
  assert.notEqual(s.feed(19), s.feed(19)); // older ones aren't kept, or asking for each would fill the memory
  assert.deepEqual(s.feed(19), s.feed(19));
  for (const since of [0, 19, 20, 29, 30, 31]) assert.equal(s.feed(since).length, s.feedSize(since));
  assert.deepEqual(slotsAfter(30), []);
  const before = s.feed(29);
  s.air(31);
  assert.deepEqual(slotsAfter(30), [31]);
  assert.deepEqual(slotsAfter(29), [30, 31]);
  assert.deepEqual(s.feed(29).subarray(0, before.length), before);
  s.close();
  const again = createStation(path); // after a restart the slot on air is already in the database
  again.air(31);
  assert.deepEqual(read(again, 30).map((x) => x.slot), [31]);
  again.close();
});

test('a lone message is as likely in any place, so the voice gives nothing away', () => {
  const s = createStation(':memory:');
  const real = Array(PER_SLOT).fill(0);
  const packet = c.seal(ann.publicKey, 'x');
  let slot = 0;
  for (let i = 0; i < 300; i++) {
    new DataView(packet.buffer).setUint32(0, i);
    s.send(packet);
    while (s.waiting()) s.air(++slot);
    const at = read(s, slot - 1)[0].packets.findIndex((p) => p[0] === packet[0] && p[3] === packet[3] && p[500] === packet[500] && p[1600] === packet[1600]);
    real[at]++;
  }
  // 60 expected each. Filling the places in order would give the first about 150.
  assert.ok(real.every((n) => n > 30 && n < 95), real.join(' '));
  s.close();
});

test('a database from before the size changed keeps its keys and drops its packets', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'ns-')), 'station.db');
  const old = new DatabaseSync(path);
  const oldTables = `CREATE TABLE IF NOT EXISTS aired (slot INTEGER PRIMARY KEY, id BLOB UNIQUE NOT NULL, packet BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS queue (id BLOB PRIMARY KEY, packet BLOB NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS keys (sign TEXT PRIMARY KEY, key BLOB NOT NULL) WITHOUT ROWID;`;
  old.exec(oldTables);
  old.prepare('INSERT INTO aired VALUES (1, ?, ?)').run(new Uint8Array(32), new Uint8Array(1418));
  old.prepare('INSERT INTO queue VALUES (?, ?)').run(new Uint8Array(32), new Uint8Array(1418));
  old.prepare('INSERT INTO keys VALUES (?, ?)').run(c.callSign(ann.publicKey), ann.publicKey);
  old.close();
  let s = createStation(path);
  assert.deepEqual([s.waiting(), s.feed(0).length, s.keyBlock(0).length], [0, 0, c.PUBLIC_KEY_SIZE]);
  s.air(1); s.send(c.decoy()); s.close();
  s = createStation(path);
  assert.deepEqual([s.waiting(), read(s).length], [1, 1], 'only once');
  s.close();
  // What the old version does at startup, for when you have to go back to it.
  const back = new DatabaseSync(path);
  back.exec(oldTables);
  back.prepare('INSERT INTO aired VALUES (?, ?, ?)').run(9, new Uint8Array(32), new Uint8Array(1418));
  assert.equal(back.prepare('SELECT COUNT(*) n FROM queue').get().n, 0);
  back.close();
});

test('a new key shows up in the list straight away', () => {
  const s = createStation(':memory:');
  assert.equal(s.keyIndex().length, 0);
  s.register(ann.publicKey);
  assert.deepEqual(new Uint8Array(s.keyBlock(0)), ann.publicKey);
  s.register(c.keysFromSeed(c.newSeed()).publicKey);
  assert.equal(s.keyBlock(0).length, 2 * c.PUBLIC_KEY_SIZE);
  s.close();
});

test('decoys keep airing while messages wait', () => {
  const s = createStation(':memory:');
  for (let i = 0; i < 200; i++) s.send(c.seal(ann.publicKey, 'x'));
  for (let i = 1; i <= 30; i++) s.air(i);
  const real = read(s).flatMap(texts).length;
  assert.ok(real > 100 && real < 200, `${real} of ${30 * PER_SLOT_BUSY} were messages`);
  s.close();
});

test('the token page is filled in, and the front page shows the same address', () => {
  const page = (name) => readFileSync(new URL(`../public/${name}.html`, import.meta.url), 'utf8');
  for (const name of ['token', 'terms']) assert.ok(!page(name).includes('[['), `${name}.html still has a blank to fill in`);
  const address = page('token').match(/token-address mono">([1-9A-HJ-NP-Za-km-z]{32,44})</)?.[1];
  assert.ok(address, 'a Solana address');
  assert.ok(page('token').includes(`explorer.solana.com/address/${address}"`), 'the link goes to the same address');
  assert.ok(page('index').includes(`id="token-address" class="token-address mono">${address}<`), 'the front page shows the same address');
});

test('the web side refuses bad sizes, other sites, unknown files and floods', async (t) => {
  const s = createStation(':memory:', () => false);
  const server = createServer(s, { hosts: parseHosts('Station.Example') }).listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); s.close(); });
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.match((await fetch(base)).headers.get('permissions-policy'), /camera=\(\), microphone=\(\)/);
  const post = (path, body, origin = base) => fetch(base + path, { method: 'POST', body, headers: origin ? { origin } : {} }).then((r) => r.status);
  assert.equal(await post('/api/send', c.decoy(), 'https://evil.example'), 403);
  assert.equal(await post('/api/send', c.decoy(), null), 403);
  assert.equal(await post('/api/send', c.decoy(), `chrome-extension://${'a'.repeat(32)}`), 403, 'only our own extension');
  assert.equal(await post('/api/send', new Uint8Array(10), 'chrome-extension://afjjdciciammnefpenoomhkgakecphob'), 400, 'ours gets past the origin check');
  const marked = (headers) => fetch(`${base}/api/send`, { method: 'POST', body: new Uint8Array(10), headers: { 'x-coldfreq': '1', ...headers } }).then((r) => r.status);
  assert.equal(await marked({}), 400, 'the Firefox extension gets past the origin check');
  for (const origin of ['https://evil.example', 'null', '', `moz-extension://${crypto.randomUUID()}`]) assert.equal(await marked({ origin }), 403, `the mark doesn't help ${origin || 'an empty origin'}`);
  assert.equal(await marked({ 'x-coldfreq': '' }), 403);
  assert.equal(await marked({ 'sec-fetch-site': 'cross-site' }), 403);
  const ask = await fetch(`${base}/api/send`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-coldfreq' } });
  assert.deepEqual([...ask.headers.keys()].filter((h) => h.startsWith('access-control')), [], 'no other site may send the mark');
  assert.equal(await post('/api/send', new Uint8Array(10)), 400);
  assert.equal(await post('/api/keys', new Uint8Array(c.PUBLIC_KEY_SIZE).fill(255)), 400);
  assert.equal(await post('/api/keys', ann.publicKey), 204);
  assert.equal((await fetch(base)).headers.get('cross-origin-opener-policy'), 'same-origin', 'a site that opened ours must not be able to change its address');
  for (const ask of ['', '?block=', '?block=1', '?block=-1', '?block=0.5', '?block=9999']) assert.equal((await fetch(`${base}/api/keys${ask}`)).status, 404, ask);
  assert.equal((await (await fetch(`${base}/api/keys/index`)).arrayBuffer()).byteLength, 16);
  const keys = new Uint8Array(await (await fetch(`${base}/api/keys?block=0`)).arrayBuffer());
  assert.equal(c.callSign(keys), c.callSign(ann.publicKey));
  assert.match(await (await fetch(`${base}/guide.html`)).text(), /How to use ColdFreq/);
  for (const page of ['token', 'privacy', 'terms', 'contact']) {
    assert.equal((await fetch(`${base}/${page}.html`)).status, 200);
    for (const from of ['index', 'guide', 'token', 'privacy', 'terms', 'contact', '404']) assert.ok(readFileSync(new URL(`../public/${from}.html`, import.meta.url), 'utf8').includes(`href="/${page}.html"`), `${from} links to ${page}`);
  }
  assert.match(await (await fetch(`${base}/robots.txt`)).text(), /Disallow: \/api\//);
  const contact = await fetch(`${base}/.well-known/security.txt`);
  assert.match(contact.headers.get('content-type'), /^text\/plain/);
  assert.ok(Date.parse((await contact.text()).match(/^Contact: https:.+\nExpires: (.+)$/m)[1]) > Date.now());
  assert.equal((await fetch(`${base}/share.png`)).headers.get('content-type'), 'image/png');
  for (const voice of ['', 'robot/', 'chip/']) for (const clip of [...'0123456789', 'break', 'end', 'intro', 'preamble']) assert.equal((await fetch(`${base}/voice/${voice}${clip}.wav`)).headers.get('content-type'), 'audio/wav', voice + clip);
  const keeps = async (path, init) => (await fetch(base + path, init)).headers.get('cache-control');
  for (const path of ['/fonts/body.woff2', '/voice/0.wav', '/voice/chip/intro.wav']) assert.equal(await keeps(path), 'max-age=604800', path);
  for (const path of ['/', '/guide.html', '/app.js', '/worker.js', '/style.css', '/api/broadcasts', '/api/keys/index', '/api/keys?block=0', '/voice/none.wav', '/fonts/none.woff2']) assert.equal(await keeps(path), 'no-store', path);
  assert.equal(await keeps('/voice/0.wav', { headers: { 'sec-fetch-site': 'cross-site' } }), 'no-store', 'a refusal must not be kept in place of the clip');
  const map = await fetch(`${base}/sitemap.xml`);
  assert.equal(map.headers.get('content-type'), 'application/xml');
  const listed = [...(await map.text()).matchAll(/<loc>https:\/\/[^/]+(\/.*?)<\/loc>/g)].map(([, path]) => path);
  assert.equal(listed.length, 6);
  for (const path of listed) assert.equal((await fetch(base + path)).status, 200, path);
  const lost = await fetch(`${base}/nothing-here`);
  assert.deepEqual([lost.status, lost.headers.get('content-type')], [404, 'text/html; charset=utf-8']);
  assert.match(await lost.text(), /Back to the station/);
  for (const path of ['/server.js', '/../server.js', '/%2e%2e/data/station.db', '/data/station.db']) assert.equal((await fetch(base + path)).status, 404);
  assert.equal((await fetch(`${base}/api/broadcasts?since=x`)).status, 400);
  assert.equal((await fetch(`${base}/api/exercise/clear`, { method: 'POST', body: 'null', headers: { origin: base } })).status, 400);
  const raw = (path) => new Promise((r) => http.get({ port: server.address().port, host: '127.0.0.1', path }, (res) => { res.resume(); r(res.statusCode); }));
  assert.equal(await raw('//'), 400);
  for (let i = 0; i < 10; i++) assert.equal(await post('/api/keys', ann.publicKey), 204, 'coming back never hits the limit');
  const fresh = [];
  for (let i = 0; i < 6; i++) fresh.push(await post('/api/keys', c.keysFromSeed(c.newSeed()).publicKey));
  assert.equal(fresh.at(-1), 429);
  const as = (host) => new Promise((r) => http.get(`${base}/api/broadcasts`, { headers: { host } }, (res) => { res.resume(); r(res.statusCode); }));
  assert.equal(await as('evil.example'), 421);
  assert.equal(await as('station.example'), 200, 'a public name it was given');
  const all = [];
  for (let i = 0; i < 12; i++) all.push(await post('/api/send', c.decoy()));
  assert.ok(all.includes(202) && all.at(-1) === 429);
});

test("somebody else's station shows its own name and none of our token, policies or addresses", async (t) => {
  const s = createStation(':memory:', () => false);
  const about = readStation({ STATION_NAME: '<b>Room 12', STATION_OWNER: ' "Ms. Rivera" ', STATION_CONTACT: 'rivera@example.com' }, 'station.example');
  const server = createServer(s, { pages: theirPages(about) }).listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); s.close(); });
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const gone of ['token.html', 'privacy.html', 'terms.html', 'contact.html', 'sitemap.xml']) assert.equal((await fetch(`${base}/${gone}`)).status, 404, gone);
  const pages = {};
  for (const path of ['', 'index.html', 'guide.html', 'about.html', 'nothing-here', 'robots.txt']) pages[path] = await (await fetch(`${base}/${path}`)).text();
  for (const [path, text] of Object.entries(pages)) {
    assert.doesNotMatch(text, /coldfreq\.com|x\.com\/|runtimeadmin\.com|8dVr1wWY|(token|privacy|terms|contact)\.html|<!--\/?(ours|theirs)|\{\{|<b>Room/i, path);
    if (path === 'robots.txt') continue;
    assert.ok(text.includes('<strong class="station-name">&#60;b&#62;Room 12</strong>'), `${path} has the station's name`);
    for (const [, link] of text.matchAll(/href="(\/[^"#]*)/g)) assert.equal((await fetch(base + link)).status, 200, `${path} links to ${link}`);
  }
  assert.match(pages['about.html'], /run by &#34;Ms\. Rivera&#34;\. To reach them: <a href="mailto:rivera@example\.com"/);
  assert.match(pages[''], /<a id="names-link"[^>]* hidden>/, 'it sells no names');
  assert.match(pages['guide.html'], /goes to station\.example,/);
  assert.match(pages['robots.txt'], /Disallow: \/api\//);
  const app = await (await fetch(`${base}/app.webmanifest`)).json();
  assert.deepEqual([app.name, app.short_name], ['<b>Room 12', '<b>Room 12'], 'on a home screen too');
  const contact = (STATION_CONTACT) => theirPages(readStation({ STATION_CONTACT }, '')).get('about.html').toString().match(/To reach them: (.*?)\.<\/p>/)?.[1];
  assert.match(contact('https://club.example/us'), /^<a href="https:\/\/club\.example\/us"/);
  for (const plain of ['javascript:alert(1)', 'http://club.example', 'the desk by the door', 'a@b?bcc=c@d']) assert.doesNotMatch(contact(plain), /<a/, plain);
  assert.match(contact('https://x.example/"onclick="y'), /^<a href="https:\/\/x\.example\/&#34;onclick=&#34;y"/);
  assert.match(theirPages(readStation({}, '')).get('about.html').toString(), /hasn't said who they are/);
  assert.throws(() => readStation({ STATION_NAME: 'x'.repeat(25) }, ''), /STATION_NAME/);
  assert.ok(isOurs(parseHosts('coldfreq.com')) && !isOurs(parseHosts('coldfreq.com.example, station.example')) && !isOurs(parseHosts()));
});

test('coldfreq.com keeps its own pages, and has no page about somebody else', async (t) => {
  const s = createStation(':memory:', () => false);
  const server = createServer(s).listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); s.close(); });
  await new Promise((r) => server.once('listening', r));
  const get = (path) => fetch(`http://127.0.0.1:${server.address().port}/${path}`);
  assert.equal((await get('about.html')).status, 404);
  assert.match(await (await get('')).text(), /id="token-address"/);
  assert.match(await (await get('contact.html')).text(), /mailto:david@runtimeadmin\.com/);
  const sent = await get('app.webmanifest');
  assert.equal(sent.headers.get('content-type'), 'application/manifest+json');
  const app = await sent.json();
  assert.equal(app.name, 'ColdFreq');
  for (const { src, sizes } of app.icons) {
    const png = Buffer.from(await (await get(src.slice(1))).arrayBuffer());
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, sizes, src);
  }
});

test('a class of 30 behind one address can all sign up and send', async (t) => {
  const s = createStation(':memory:', () => false);
  const server = createServer(s, { share: 30 }).listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); s.close(); });
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body) => fetch(base + path, { method: 'POST', body, headers: { origin: base } }).then((r) => r.status);
  for (let i = 0; i < 30; i++) {
    assert.equal(await post('/api/keys', c.keysFromSeed(c.newSeed()).publicKey), 204, `student ${i + 1} signs up`);
    assert.equal(await post('/api/send', c.decoy()), 202, `student ${i + 1} sends`);
  }
});

test('told to stop, the server finishes the reply it is sending and then closes everything', async (t) => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import http from 'node:http';
    import { closeOnSignal } from ${JSON.stringify(new URL('../server.js', import.meta.url).href)};
    const server = http.createServer((req, res) => { process.emit('SIGTERM'); setTimeout(() => res.end('all of it'), 300); });
    closeOnSignal(server, () => console.log('closed'));
    server.listen(0, '127.0.0.1', () => console.log(String(server.address().port)));`], { stdio: ['ignore', 'pipe', 'ignore'] }); // a bare number is printed in color in some terminals
  t.after(() => child.kill());
  let said = '';
  child.stdout.on('data', (d) => { said += d; });
  const exit = once(child, 'exit');
  await once(child.stdout, 'data');
  const started = Date.now();
  assert.equal(await (await fetch(`http://127.0.0.1:${said.trim()}`)).text(), 'all of it');
  assert.deepEqual(await exit, [0, null]);
  assert.match(said, /closed/);
  assert.ok(Date.now() - started < 4000, 'without waiting for the cutoff');
});

test('another program writing to the database only delays a broadcast or a new key', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'station-')), 'station.db');
  const s = createStation(path, () => false, 1);
  const busy = async (work) => {
    const other = spawn(process.execPath, ['-e', `
      const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);
      db.exec('BEGIN IMMEDIATE');
      console.log('writing');
      setTimeout(() => db.exec('COMMIT'), 500);`, path], { stdio: ['ignore', 'pipe', 'ignore'] });
    const done = once(other, 'exit');
    await once(other.stdout, 'data');
    work();
    await done;
  };
  s.register(ann.publicKey);
  s.send(c.seal(ann.publicKey, 'on time'));
  await busy(() => s.air(1));
  assert.deepEqual(read(s).map(texts), [['on time']]);
  const bob = c.keysFromSeed(c.newSeed()).publicKey;
  await busy(() => assert.equal(s.register(bob), 204)); // the list is full, so this reads before it writes
  assert.deepEqual(new Uint8Array(s.keyBlock(0)), bob);
  s.close();
});

test('a full key list takes a new key in place of an old one, and a restore never pushes one out', () => {
  const s = createStation(':memory:', undefined, 5);
  const keys = Array.from({ length: 30 }, () => c.keysFromSeed(c.newSeed()).publicKey);
  for (const key of keys) {
    assert.equal(s.register(key), 204);
    assert.ok(s.listed(key));
    assert.ok(s.keyBlock(0).length <= 5 * c.PUBLIC_KEY_SIZE);
  }
  const listed = () => keys.filter((key) => s.listed(key));
  const before = listed();
  assert.equal(before.length, 5);
  const bySign = [...keys].sort((a, b) => (c.callSign(a) < c.callSign(b) ? -1 : 1));
  assert.notDeepEqual(new Set(before), new Set(bySign.slice(-5)), 'the place given up is random, not always the first');
  for (const key of before) assert.equal(s.register(key), 204);
  assert.deepEqual(listed(), before, 'coming back while listed pushes nobody out');
  const dropped = keys.find((key) => !s.listed(key));
  assert.equal(s.restore([dropped, keys.find((key) => s.listed(key))]), 1);
  assert.deepEqual(listed(), before);
  assert.equal(s.register(new Uint8Array(c.PUBLIC_KEY_SIZE).fill(255)), 400);
  assert.deepEqual(listed(), before, 'a bad key pushes nobody out');
  assert.equal(s.register(dropped), 204);
  assert.ok(s.listed(dropped));
  s.close();
});

test('the quick key check refuses exactly what locking a message would', () => {
  const canSeal = (key) => { try { c.seal(key, ''); return true; } catch { return false; } };
  const P = 2n ** 255n - 19n;
  const withX = (n) => { const k = ann.publicKey.slice(); for (let i = 0; i < 32; i++) k[c.PUBLIC_KEY_SIZE - 32 + i] = Number((n >> BigInt(8 * i)) & 255n); return k; };
  // The X25519 points that give everyone the same secret, with and without the spare top bit.
  const weak = [0n, 1n, P - 1n, P, P + 1n, 325606250916557431795983626356110631294008115727848805560023387167927233504n, 39382357235489614581723060781553021112529911719440698176882885853963445705823n]
    .flatMap((n) => [withX(n), withX(n + 2n ** 255n)]);
  const tooBig = [0, 500, 1149].map((at) => ann.publicKey.slice().fill(255, at, at + 3));
  for (const key of [...weak, ...tooBig, new Uint8Array(c.PUBLIC_KEY_SIZE), new Uint8Array(c.PUBLIC_KEY_SIZE).fill(255)]) assert.deepEqual([usableKey(key), canSeal(key)], [false, false]);
  for (const key of [ann.publicKey, withX(9n), withX(P + 2n), withX(2n ** 255n - 1n)]) assert.deepEqual([usableKey(key), canSeal(key)], [true, true]);
});

test('call signs saved together are all listed, and a failed write lists none of them', () => {
  const s = createStation(':memory:', undefined, 8);
  const keys = Array.from({ length: 30 }, () => c.keysFromSeed(c.newSeed()).publicKey);
  const bad = new Uint8Array(c.PUBLIC_KEY_SIZE).fill(255);
  assert.deepEqual(s.registerAll([keys[0], bad, keys[1], keys[0], keys[2]]), [204, 400, 204, 204, 204]);
  assert.equal(s.keyBlock(0).length, 3 * c.PUBLIC_KEY_SIZE, 'the one sent twice is listed once');
  assert.deepEqual(s.registerAll([keys[0], bad]), [204, 400]);
  assert.deepEqual(s.registerAll([]), []);
  s.registerAll(keys); // more than fit
  const inBlock = () => { const b = s.keyBlock(0); return Array.from({ length: b.length / c.PUBLIC_KEY_SIZE }, (_, i) => c.callSign(b.subarray(i * c.PUBLIC_KEY_SIZE, (i + 1) * c.PUBLIC_KEY_SIZE))).sort(); };
  assert.equal(inBlock().length, 8);
  assert.deepEqual(inBlock(), keys.filter((key) => s.listed(key)).map(c.callSign).sort(), 'the list people download matches the saved one');
  s.close();

  const path = join(mkdtempSync(join(tmpdir(), 'station-')), 'station.db');
  const t = createStation(path);
  t.register(keys[0]);
  const other = new DatabaseSync(path);
  other.exec("CREATE TRIGGER full BEFORE INSERT ON keys WHEN (SELECT COUNT(*) FROM keys) >= 3 BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  const tag = t.keyIndex();
  assert.throws(() => t.registerAll(keys.slice(1, 6)), /disk full/);
  assert.deepEqual(t.keyIndex(), tag);
  assert.deepEqual(keys.slice(0, 6).map((key) => t.listed(key)), [true, false, false, false, false, false]);
  other.exec('DROP TRIGGER full');
  other.close();
  assert.deepEqual(t.registerAll(keys.slice(1, 6)), [204, 204, 204, 204, 204]);
  t.close();
});

test('sign-ups that arrive together each get their own answer', async (t) => {
  const s = createStation(':memory:');
  let writes = 0;
  const { registerAll } = s;
  s.registerAll = function (keys) { writes++; return registerAll.call(this, keys); };
  const server = createServer(s, { share: 100 }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); s.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const join = (body) => fetch(`${base}/api/keys`, { method: 'POST', body, headers: { Origin: base } }).then((r) => r.status);
  const keys = Array.from({ length: 12 }, () => c.keysFromSeed(c.newSeed()).publicKey);
  const bad = new Uint8Array(c.PUBLIC_KEY_SIZE).fill(255);
  assert.deepEqual(await Promise.all([...keys, bad].map(join)), [...keys.map(() => 204), 400]);
  assert.ok(keys.every((key) => s.listed(key)));
  assert.ok(writes < 13, `${writes} writes for 13 sign-ups`);
  s.registerAll = () => { writes++; throw new Error('disk full'); };
  const late = c.keysFromSeed(c.newSeed()).publicKey;
  assert.equal(await join(late), 500);
  s.registerAll = registerAll;
  assert.equal(await join(late), 204, 'one failed group does not stop the next');
});

test('the key list comes in blocks, and a change only touches the block it is in', () => {
  const s = createStation(':memory:');
  assert.equal(s.keyIndex().length, 0);
  assert.equal(s.keyBlock(0), undefined);
  // Any bytes will do for a key here, apart from the ML-KEM numbers having to be small enough.
  const key = (n) => { const k = new Uint8Array(c.PUBLIC_KEY_SIZE); new DataView(k.buffer).setUint32(c.PUBLIC_KEY_SIZE - 36, n); k[c.PUBLIC_KEY_SIZE - 1] = 9; return k; };
  assert.equal(s.restore(Array.from({ length: 251 }, (_, i) => key(i))), 251);
  const tags = () => s.keyIndex().toString('hex').match(/.{32}/g);
  const all = () => tags().flatMap((_, i) => { const b = s.keyBlock(i); return Array.from({ length: b.length / c.PUBLIC_KEY_SIZE }, (_, k) => c.callSign(b.subarray(k * c.PUBLIC_KEY_SIZE, (k + 1) * c.PUBLIC_KEY_SIZE))); });
  const before = tags();
  assert.equal(before.length, 2);
  assert.equal(all().length, 251);
  assert.deepEqual(all().slice(0, 250), all().slice(0, 250).sort(), 'a block does not show who joined first');
  s.register(key(251));
  assert.equal(tags()[0], before[0]);
  assert.notEqual(tags()[1], before[1]);
  const gone = c.callSign(key(7));
  assert.equal(s.dropKey(gone), true);
  assert.equal(s.dropKey(gone), false);
  assert.equal(new Set(all()).size, 251, 'nobody else is lost or listed twice');
  assert.ok(!all().includes(gone));
  assert.equal(s.keyBlock(2), undefined);
  assert.equal(s.restore([key(7), key(8)]), 2, 'one new, one already there');
  assert.equal(new Set(all()).size, 252);
  s.close();
});
