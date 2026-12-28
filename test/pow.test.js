import test from 'node:test';
import assert from 'node:assert/strict';
import { solvePow, verifyPow } from '../src/pow.js';
import { decoy } from '../src/crypto.js';
import { createServer, createStation, exerciseFor } from '../server.js';
import { clearKeyOf, rosterProof } from '../src/exercise.js';

const listen = async (station, options) => {
  const server = createServer(station, options).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  return { base: `http://127.0.0.1:${server.address().port}`, stop: () => { server.close(); server.closeAllConnections(); station.close(); } };
};

test('a stamp fits one packet and goes stale', () => {
  const p = decoy();
  const nonce = solvePow(p, 12);
  assert.equal(verifyPow(p, nonce, 12), true);
  assert.equal(verifyPow(p, nonce, 12, { nowMs: Date.now() + 15 * 60_000 }), false);
  const altered = p.slice();
  altered[0] ^= 1;
  assert.equal(verifyPow(altered, nonce, 12), false);
  for (const bad of [undefined, '', 'zzzzzzzz', '0'.repeat(9)]) assert.equal(verifyPow(p, bad, 12), false);
});

test('the station refuses a packet without a stamp', async (t) => {
  const { base, stop } = await listen(createStation(':memory:'), { powBits: 10 });
  t.after(stop);
  const packet = decoy();
  const send = (headers) => fetch(`${base}/api/send`, { method: 'POST', body: packet, headers: { origin: base, ...headers } });
  assert.equal((await send({})).status, 428);
  const ok = await send({ 'x-coldfreq-pow': solvePow(packet, 10) });
  assert.equal(ok.status, 202);
  assert.equal(ok.headers.get('x-coldfreq-pow-bits'), '10');
});

test('share multiplies the limits', async (t) => {
  for (const [share, first] of [[1, 10], [3, 30]]) {
    const { base, stop } = await listen(createStation(':memory:'), { share });
    t.after(stop);
    let taken = 0;
    while ((await fetch(`${base}/api/send`, { method: 'POST', body: decoy(), headers: { origin: base } })).status === 202) taken++;
    assert.equal(taken, first);
  }
});

test('one exercise a week from the start date, and none without one', () => {
  const list = [{ id: 'a' }, { id: 'b' }];
  const day = (n) => Date.parse('2027-01-01') + n * 86400_000;
  assert.deepEqual([-1, 0, 6, 7, 13, 14].map((n) => exerciseFor(list, '2027-01-01', day(n))?.id), [undefined, 'a', 'a', 'b', 'b', undefined]);
  assert.equal(exerciseFor(list, null, day(0)), null);
  assert.equal(exerciseFor(list, null, day(0), true).id, 'a');
});

test('the roster takes a right answer, holds 50 names, and a name can be removed', async (t) => {
  const s = createStation(':memory:');
  const clearKey = clearKeyOf('X', 'BIRCH');
  const { base, stop } = await listen(s, { review: true, exercises: [{ id: 'X', title: '', brief: '', stages: [], clearKey }] });
  t.after(stop);
  const shown = await (await fetch(`${base}/api/exercise`)).text();
  assert.ok(!shown.includes(clearKey));
  const clear = (body) => fetch(`${base}/api/exercise/clear`, { method: 'POST', body: JSON.stringify(body), headers: { origin: base } });
  assert.equal((await clear({ id: 'X', handle: 'WATCH-07', proof: rosterProof(clearKey, 'WATCH-07') })).status, 200);
  assert.equal((await clear({ id: 'X', handle: 'OTHER', proof: rosterProof(clearKey, 'WATCH-07') })).status, 403);
  const again = await clear({ id: 'X', handle: 'watch-07', proof: rosterProof(clearKey, 'watch-07') });
  assert.deepEqual([again.status, await again.text()], [409, 'taken']);
  assert.equal((await clear({})).status, 429);
  for (let i = 2; i <= 50; i++) assert.equal(s.logRoster('X', `OP-${i}`, i), 'added');
  assert.equal(s.logRoster('X', 'watch-07', 1), 'taken');
  assert.equal(s.logRoster('X', 'OP-51', 51), 'full');
  assert.equal(s.dropRoster('X', 'watch-07'), true);
  assert.equal(s.roster('X').length, 49);
});
