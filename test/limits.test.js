import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, createStation } from '../server.js';
import { createHolds, createLimits, networksOf, parseProxies, visitorAddress } from '../limits.js';
import * as c from '../src/crypto.js';

test('an IPv6 /64 is one network, however the address is written', () => {
  assert.deepEqual(networksOf('2001:db8:1:2::1'), networksOf('2001:0db8:0001:0002:ffff:ffff:ffff:ffff'));
  assert.notDeepEqual(networksOf('2001:db8:1:2::1')[0], networksOf('2001:db8:1:3::1')[0]);
  assert.deepEqual(networksOf('2001:db8:1:2::1')[1], networksOf('2001:db8:1:3::1')[1]);
  assert.deepEqual(networksOf('::1'), [['0:0:0:0::/64', 1], ['0:0:0::/48', 4], ['0:0::/32', 64]]);
  assert.deepEqual(networksOf('203.0.113.9'), [['203.0.113.9', 1], ['203.0.113.0/24', 16]]);
  assert.deepEqual(networksOf('unknown'), [['unknown', 1]]);
});

test('X-Forwarded-For is only believed when our own proxy wrote it', () => {
  const none = parseProxies();
  const ours = parseProxies('10.0.0.1, 198.51.100.0/24');
  assert.equal(visitorAddress('203.0.113.9', '1.1.1.1', ours), '203.0.113.9', 'a visitor cannot pick an address');
  assert.equal(visitorAddress('10.0.0.1', '1.1.1.1', none), '10.0.0.1');
  assert.equal(visitorAddress('::ffff:10.0.0.1', '6.6.6.6, 203.0.113.9', ours), '203.0.113.9', 'what the visitor made up is ignored');
  assert.equal(visitorAddress('10.0.0.1', '6.6.6.6, 203.0.113.9, 198.51.100.7', ours), '203.0.113.9', 'two proxies');
  assert.equal(visitorAddress('10.0.0.1', '6.6.6.6, junk', ours), '10.0.0.1');
  assert.equal(visitorAddress('10.0.0.1', undefined, ours), '10.0.0.1');
  for (const bad of ['nope', '10.0.0.1/x', '10.0.0.0/33', '10.0.0.0/']) assert.throws(() => parseProxies(bad), bad);
});

test('an allowance refills over time, and refusals use nothing up', () => {
  let time = 1e12;
  const take = createLimits(() => time);
  const rule = [{ name: 'x', max: 3, window: 3000 }];
  const tries = (n, who = '203.0.113.9') => Array.from({ length: n }, () => take(who, rule)).filter(Boolean).length;
  assert.equal(tries(10), 3);
  assert.equal(tries(1, '203.0.113.10'), 1);
  time += 1000;
  assert.equal(tries(10), 1);
  time += 3000;
  assert.equal(tries(10), 3);
});

test('hopping around a block of addresses does not help much', () => {
  const taken = (address) => {
    const take = createLimits(() => 1e12);
    let n = 0;
    for (let i = 0; i < 1000; i++) n += take(address(i), [{ name: 'x', max: 3, window: 3000 }]);
    return n;
  };
  assert.equal(taken((i) => `2001:db8:1:${i.toString(16)}::1`), 12, 'an IPv6 /48');
  assert.equal(taken((i) => `2001:db8:${i.toString(16)}::1`), 192, 'an IPv6 /32');
  assert.equal(taken((i) => `203.0.113.${i % 256}`), 48, 'an IPv4 /24');
});

test('flooding one limit does not wipe the counts for another', () => {
  const take = createLimits(() => 1e12);
  const send = [{ name: 'send', max: 1, window: 1000 }];
  assert.equal(take('203.0.113.9', send), true);
  for (let i = 0; i < 60_000; i++) take(`198.${i >> 16}.${(i >> 8) & 255}.${i & 255}`, [{ name: 'request', max: 9, window: 1000 }]);
  assert.equal(take('203.0.113.9', send), false);
});

test('a few networks cannot fill the queue, and newcomers still get in', async (t) => {
  let time = 1e12;
  const s = createStation(':memory:', () => false);
  const server = createServer(s, { proxies: parseProxies('127.0.0.1'), now: () => time }).listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); s.close(); });
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const packet = c.decoy();
  let n = 0;
  const send = (who) => {
    new DataView(packet.buffer).setUint32(0, n++);
    return fetch(`${base}/api/send`, { method: 'POST', body: packet, headers: { origin: base, 'x-forwarded-for': who } }).then((r) => r.status);
  };
  const flood = [];
  for (let i = 0; i < 20 * 12; i++) flood.push(await send(`198.51.${i % 20}.1`));
  assert.equal(flood.filter((x) => x === 202).length, 100);
  assert.equal(await send('198.51.1.1'), 503);
  assert.equal(await send('203.0.113.9'), 202, 'a newcomer gets in');
  assert.equal(await send('203.0.113.9'), 202, 'twice');
  assert.equal(await send('203.0.113.9'), 503, 'but not three times');
  time += 3600_000;
  assert.equal(await send('203.0.113.9'), 202, 'and again an hour later');
  for (let i = 0; s.waiting() < 250; i++) await send(`192.${i}.0.1`);
  time += 3600_000;
  assert.equal(await send('203.0.113.9'), 503, 'past 250, an hour is not enough for someone who sent today');
  assert.equal(await send('203.0.113.10'), 202, 'a newcomer still gets in');
  assert.equal(await send('203.0.113.10'), 202, 'with both halves of a two-person message');
  assert.equal(await send('203.0.113.10'), 503);
  for (let i = 0; s.waiting() < 500; i++) await send(`193.${i}.0.1`);
  assert.equal(await send('203.0.113.77'), 503);
  s.air(1);
  assert.equal(await send('203.0.113.77'), 202, 'being turned away from a full queue used nothing up');
});

test('downloads and requests are limited too', async (t) => {
  const s = createStation(':memory:');
  const server = createServer({ ...s, keyBlock: () => Buffer.alloc(6_080_000) }, { proxies: parseProxies('127.0.0.1') }).listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); s.close(); });
  await new Promise((r) => server.once('listening', r));
  const agent = new http.Agent({ keepAlive: true, maxSockets: 8 });
  t.after(() => agent.destroy());
  const get = (path, who, more) => new Promise((ok, no) => http.get({ port: server.address().port, host: '127.0.0.1', path, agent, headers: { 'x-forwarded-for': who, ...more } },
    (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); }).on('error', no));
  const lists = [];
  for (let i = 0; i < 28; i++) lists.push(await get('/api/keys?block=0', '203.0.113.1'));
  assert.equal(lists.filter((x) => x === 200).length, 24);
  assert.equal(await get('/api/keys?block=0', '203.0.113.2'), 200);
  assert.equal(await get('/api/keys?block=0', '203.0.113.4', { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'image' }), 403);
  assert.equal(await get('/', '203.0.113.4', { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document' }), 200, 'a link from another site works');
  const many = await Promise.all(Array.from({ length: 3100 }, () => get('/nothing', '203.0.113.3')));
  assert.ok(many.filter((x) => x === 404).length < 3050 && many.includes(429));
});

test('bytes on their way out are capped for a network, an IPv6 /48 and the station, and given back', () => {
  const hold = createHolds(10, 100);
  const back = hold('1.1.1.1', 10);
  assert.equal(hold('1.1.1.1', 1), 'network');
  back();
  assert.equal(typeof hold('1.1.1.1', 10), 'function');
  for (const net of [1, 2, 3]) assert.equal(typeof hold(`2001:db8:0:${net}::1`, 10), 'function');
  assert.equal(hold('2001:db9::1', 71), 'network');
  const wide = createHolds(10, 1000);
  for (const net of [1, 2, 3, 4]) wide(`2001:db8:0:${net}::1`, 10);
  assert.equal(wide('2001:db8:0:5::1', 1), 'network');
});

test('a hundred networks holding all they can leave room for others to get broadcasts', () => {
  const page = 535_000;
  const fill = (hold, address, n) => { for (let more = true; more;) { more = false; for (let i = 0; i < n; i++) if (typeof hold(address(i), page) === 'function') more = true; } };
  const hold = createHolds(20e6, 150e6);
  fill(hold, (i) => `198.51.${i}.1`, 100);
  assert.equal(hold('198.51.0.1', page), 'station');
  assert.equal(typeof hold('203.0.113.9', page), 'function');
  const block = createHolds(20e6, 150e6);
  fill(block, (i) => `198.51.100.${i}`, 256);
  assert.equal(typeof block('203.0.113.9', page), 'function', 'nor can one block of addresses');
  assert.equal(typeof createHolds(20e6, 150e6, 20)('10.0.0.2', 100e6), 'function', 'an address that stands for many visitors may hold more');
});

// Windows takes a whole reply off our hands at once, read or not, so there's nothing left to count.
test('visitors who ask for downloads and never read them are refused, then dropped', { skip: process.platform === 'win32' }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = createStation(':memory:');
  const server = createServer({ ...s, keyBlock: () => Buffer.alloc(6_080_000) }, { proxies: parseProxies('127.0.0.1') }).listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); s.close(); });
  await new Promise((r) => server.once('listening', r));
  const { port } = server.address();
  // Asks `times` over on one connection and reads only the start of the first answer.
  const ask = (who, times = 1) => new Promise((ok, no) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(`GET /api/keys?block=0 HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: ${who}\r\n\r\n`.repeat(times)));
    socket.on('error', no);
    socket.once('data', (data) => { socket.pause(); socket.removeAllListeners('error').on('error', () => {}); ok({ socket, status: Number(data.toString('latin1', 9, 12)) }); });
  });
  const leave = async ({ socket }) => {
    socket.destroy();
    while (await new Promise((r) => server.getConnections((_, n) => r(n))) > 0) await new Promise((r) => setImmediate(r));
  };

  const first = [];
  for (let i = 0; i < 4; i++) first.push(await ask('203.0.113.1'));
  assert.deepEqual(first.map((x) => x.status), [200, 200, 200, 429]);
  assert.equal((await ask('203.0.113.2')).status, 200, 'someone else is not affected');

  const gone = Promise.all(first.slice(0, 3).map(({ socket }) => new Promise((r) => { socket.once('close', r); socket.resume(); })));
  t.mock.timers.tick(20_001);
  await gone;
  assert.equal((await ask('203.0.113.1')).status, 200, 'the space is given back');

  server.closeAllConnections();
  await leave(first[3]);
  await leave(await ask('203.0.113.3', 3)); // two of these wait behind the first
  for (let i = 0; i < 3; i++) assert.equal((await ask('203.0.113.3')).status, 200, 'and also after leaving with replies still waiting');

  const statuses = [];
  for (let i = 10; i < 34; i++) statuses.push((await ask(`203.0.113.${i}`)).status);
  assert.deepEqual([statuses[0], statuses.at(-1)], [200, 503], 'the whole station has a cap too');
});
