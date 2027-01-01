import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, createStation } from '../server.js';
import { createNames, parseBlocklist } from '../names.js';
import { BURN_ACCOUNT, MINT, createPricer, keepPrice, readBurns, readSupply, solana, unitsBurned } from '../burns.js';
import * as c from '../src/crypto.js';
import { NAMES_MAX, NAME_USD, TAG_SIZE, answerChallenge, claimCode, cleanName, codeHash, formatAmount, packTable, readTable, skeleton } from '../src/names.js';
import { checkSigner, claimedSigner, makeSigner, sharedKey } from '../src/signer.js';

const person = () => { const seed = c.newSeed(); const keys = c.keysFromSeed(seed); return { seed, ...keys, sign: c.callSign(keys.publicKey) }; };
const [ann, bob, eve] = [person(), person(), person()];
const HOUR = 3600_000;

// A transaction the way Solana's jsonParsed reply gives it.
const burnTx = (units, { before = 0, err = null, at = Date.now(), mint = MINT, account = BURN_ACCOUNT } = {}) => ({
  blockTime: Math.floor(at / 1000),
  transaction: { message: { accountKeys: [{ pubkey: 'payer' }, { pubkey: account }] } },
  meta: {
    err,
    preTokenBalances: before ? [{ accountIndex: 1, mint, uiTokenAmount: { amount: String(before) } }] : [],
    postTokenBalances: [{ accountIndex: 1, mint, uiTokenAmount: { amount: String(before + units) } }],
  },
});
// Solana, with these transactions on the burn account, oldest first.
const chain = (txs) => async (method, [what, { until, before, limit } = {}]) => {
  if (method === 'getTransaction') return txs.find((t) => t.sig === what)?.tx ?? null;
  const list = txs.map((t) => ({ signature: t.sig, err: t.tx?.meta.err ?? null, blockTime: t.tx?.blockTime ?? null })).reverse();
  const from = before ? list.findIndex((x) => x.signature === before) + 1 : 0;
  const to = until ? list.findIndex((x) => x.signature === until) : list.length;
  return list.slice(from, to).slice(0, limit);
};

test('a signed message proves its sender to the person it was for, and to nobody else', () => {
  const sign = (body) => makeSigner(ann.seed, ann.publicKey, bob.publicKey, 100, body);
  const got = c.open(bob.secretKey, c.seal(bob.publicKey, 'hi', null, sign));
  assert.equal(got.text, 'hi');
  assert.equal(claimedSigner(got.signer), ann.sign);
  const check = (block, body, slot = 100, by = ann) => checkSigner(block, bob.seed, bob.publicKey, by.publicKey, slot, body);
  assert.ok(check(got.signer, got.body));
  assert.ok(!check(got.signer, new TextEncoder().encode('ho')), 'other words');
  assert.ok(!check(got.signer, got.body, 100, eve), 'another key');
  assert.ok(!check(got.signer, got.body, 100 + 1441) && !check(got.signer, got.body, 97), 'aired again later, or dated ahead');
  // Eve can put Ann's call sign in, but not the rest.
  const fake = makeSigner(eve.seed, eve.publicKey, bob.publicKey, 100, got.body);
  fake.set(got.signer.subarray(0, 13));
  assert.equal(claimedSigner(fake), ann.sign);
  assert.ok(!check(fake, got.body));
  for (let i = 0; i < got.signer.length; i++) { const bad = got.signer.slice(); bad[i] ^= 1; assert.ok(!check(bad, got.body), `byte ${i}`); }
  // Bob can't pass Ann's proof on to Eve, and it doesn't work in the other direction.
  assert.ok(!checkSigner(got.signer, eve.seed, eve.publicKey, ann.publicKey, 100, got.body));
  assert.ok(!checkSigner(makeSigner(bob.seed, bob.publicKey, ann.publicKey, 100, got.body), bob.seed, bob.publicKey, ann.publicKey, 100, got.body));
  assert.deepEqual(sharedKey(ann.seed, bob.publicKey), sharedKey(bob.seed, ann.publicKey));
});

test('a signed packet is the same size, fits beside a code-word proof, and an unsigned one has no signer', () => {
  const signer = new Uint8Array(c.SIGNER_SIZE).fill(7), proof = new Uint8Array(c.PROOF_SIZE).fill(9);
  const most = c.TEXT_MAX - c.SIGNER_SIZE - c.PROOF_SIZE;
  const packet = c.seal(bob.publicKey, 'x'.repeat(most), () => proof, () => signer);
  assert.equal(packet.length, c.PACKET_SIZE);
  const got = c.open(bob.secretKey, packet);
  assert.deepEqual([got.text.length, got.proof, got.signer], [most, proof, signer]);
  assert.throws(() => c.seal(bob.publicKey, 'x'.repeat(most + 1), () => proof, () => signer), /too long/);
  for (const n of [0, 5, 966, 967, 968, 1000]) assert.equal(c.open(bob.secretKey, c.seal(bob.publicKey, 'x'.repeat(n))).signer, null, `${n} letters`);
  assert.equal(c.open(bob.secretKey, c.seal(bob.publicKey, 'x', () => proof)).signer, null);
});

test('names are letters only, and look-alikes count as the same name', () => {
  assert.equal(cleanName(' nightowl '), 'NIGHTOWL');
  for (const bad of ['OWL', 'NIGHT0WL', 'NIGHT OWL', 'NIGHTOWL!', 'АDMIRAL', 'ABCDEFGHIJKLM', '', null, 'owl\nabc']) assert.equal(cleanName(bad), null, String(bad));
  for (const [a, b] of [['NIGHTOWL', 'NIGHTOVVL'], ['NIGHTOWL', 'NIGHTOWI'], ['NIGHTOWL', 'NIGHTOUUL'], ['NIGHTOWL', 'NIGHTOVUL'], ['MODERN', 'MODEM'], ['VWAGON', 'VVVAGON'], ['VWAGON', 'WVAGON'], ['QUEEN', 'OUEEN']]) assert.equal(skeleton(a), skeleton(b), `${a} ${b}`);
  assert.notEqual(skeleton('NIGHTOWL'), skeleton('NIGHTHAWK'));
  const blocked = parseBlocklist('# words\nbadword\n=EXACT\n');
  assert.deepEqual(['MYBADWORD', 'EXACT', 'EXACTLY', 'COLDFREQHELP', 'NIGHTOWL'].map(blocked), [true, true, false, true, false]);
  for (const near of ['COLDFREEQ', 'KOLDFREQ', 'COLDFRQ', 'COLDFERQ', 'OLDFREQ', 'RUNTIMEADMN', 'RVNTIMEADMIM', 'ADMYN']) assert.ok(blocked(near), `${near} is one slip away`);
  for (const fine of ['OLDFREAKY', 'COLDFRONT', 'BADWARD', 'SUPERMAN', 'ADMIRAL', 'STALLION']) assert.ok(!blocked(fine), fine);
  assert.throws(() => parseBlocklist('two words'), /isn't a word/);
});

test('the page works out call signs itself and refuses a table with anything out of place', () => {
  const a = { name: 'NIGHTOVVL', key: ann.publicKey }, z = { name: 'SECOND', key: bob.publicKey };
  const good = packTable([a, z]);
  const table = readTable(good);
  assert.deepEqual([...table.byName.keys()], ['NIGHTOVVL', 'SECOND']);
  assert.equal(table.byName.get('NIGHTOVVL').sign, ann.sign);
  assert.equal(readTable(packTable([])).byName.size, 0);
  const marked = {
    'a look-alike': [a, { name: 'NIGHTOWL', key: bob.publicKey }],
    'a call sign twice': [a, { name: 'SECOND', key: ann.publicKey }],
    'a name too short': [{ name: 'BAD', key: eve.publicKey }],
    'a name in small letters': [{ name: 'second', key: eve.publicKey }],
    'a space on the end': [{ name: 'SECOND ', key: eve.publicKey }],
    'a name with bytes after the zeros': [{ name: 'SECOND\0\0A', key: eve.publicKey }],
    'another order': [z, a],
  };
  for (const [why, entries] of Object.entries(marked)) assert.throws(() => readTable(packTable(entries)), /Not a table/, why);
  for (const data of [new Uint8Array(3), good.subarray(0, -1), Buffer.concat([good, Buffer.from('x')])]) assert.throws(() => readTable(data), /Not a table/);
});

const readySation = (now = Date.now()) => { const names = createNames(':memory:'); names.setPrice(0.0000025, now); names.setRead(now); return names; };

test('a burn of the exact amount pays for one name, once, even after a restart', async () => {
  const now = Date.now();
  const names = readySation(now);
  const [a, b] = [codeHash(claimCode(ann.seed)), codeHash(claimCode(bob.seed))];
  assert.equal(names.status(a, now).state, 'none');
  const { units } = names.order(a, now), other = names.order(b, now).units;
  assert.equal(Math.floor(units / 1e6), Math.ceil(NAME_USD / 0.0000025));
  assert.equal(names.order(a, now).units, units, 'asking again gives the same amount');
  assert.notEqual(units, other);
  const txs = [
    { sig: 's1', tx: burnTx(units + 1, { at: now }) },
    { sig: 's2', tx: burnTx(units, { at: now, err: { some: 'error' } }) },
    { sig: 's3', tx: burnTx(units, { at: now - HOUR }) }, // from before the order
    { sig: 's4', tx: burnTx(units, { at: now, mint: 'other' }) },
  ];
  assert.deepEqual(await readBurns(names, chain(txs), now), { read: 4, matched: 0 });
  assert.equal(names.status(a, now).state, 'waiting');
  txs.push({ sig: 's5', tx: burnTx(units, { at: now, before: 999 }) }, { sig: 's6', tx: burnTx(units, { at: now }) });
  assert.deepEqual(await readBurns(names, chain(txs), now), { read: 2, matched: 1 });
  assert.deepEqual(await readBurns(names, chain(txs), now), { read: 0, matched: 0 });
  assert.equal(names.status(a, now).state, 'paid');
  assert.equal(names.claim('NIGHTOWL', bob.sign, b), 'unpaid');
  assert.equal(names.claim('NIGHTOWL', ann.sign, a), null);
  assert.equal(names.claim('OTHERNAME', ann.sign, a), 'unpaid', 'a burn is good for one name');
  assert.deepEqual(names.all().map((r) => ({ ...r })), [{ name: 'NIGHTOWL', sign: ann.sign }], 'the table holds a name and a call sign and nothing else');
  // A second burn for the same person, and the name rules.
  names.burned({ units: other, at: now, signature: 's7' });
  assert.equal(names.claim('NIGHTOVVL', bob.sign, b), 'taken');
  assert.equal(names.claim('COLDFREQ', bob.sign, b), 'blocked');
  assert.equal(names.claim('BOBCAT', ann.sign, b), 'named');
  assert.equal(names.claim('BOBCAT', bob.sign, b), null, 'none of those used the burn up');
  names.close();
});

test('a transaction that cannot be read stops the reader there, and nothing is skipped', async () => {
  const now = Date.now();
  const names = readySation(now);
  const code = codeHash('x');
  const { units } = names.order(code, now);
  const txs = [{ sig: 's1', tx: burnTx(5, { at: now }) }, { sig: 's2', tx: null }, { sig: 's3', tx: burnTx(units, { at: now }) }];
  await assert.rejects(readBurns(names, chain(txs), now), /left out/);
  assert.equal(names.cursor(), 's1');
  txs[1].tx = burnTx(7, { at: now });
  assert.deepEqual(await readBurns(names, chain(txs), now), { read: 2, matched: 1 });
  assert.equal(unitsBurned(burnTx(12, { before: 30 })), 12);
  assert.equal(unitsBurned(burnTx(-12, { before: 30 })), 0, 'someone finishing the burn');
  // More than one page of new transactions, with an order open that any of them could be paying for.
  names.order(codeHash('open'), now);
  const many = Array.from({ length: 2300 }, (_, i) => ({ sig: `m${i}`, tx: burnTx(1, { at: now }) }));
  assert.equal((await readBurns(names, chain([...txs, ...many]), now)).read, 2300);
  names.close();
});

test('a busy burn account with the longest memos does not stop the reader, and a busy or dropped answer is only a pause', async (t) => {
  const now = Date.now();
  const names = readySation(now);
  const { units } = names.order('a', now);
  const memo = `[4000] ${'\u0001'.repeat(4000)}`; // six bytes each once it's JSON, and longer than a transaction can hold
  const txs = [{ sig: 'paid', tx: burnTx(units, { at: now }) }, ...Array.from({ length: 450 }, (_, i) => ({ sig: `m${i}`, tx: burnTx(0, { at: now }) }))];
  let asked = 0;
  const server = createHttpServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    asked++;
    if (asked === 3) { res.statusCode = 429; return res.end(); }
    if (asked === 5) return req.socket.destroy();
    const { method, params } = JSON.parse(body);
    const got = await chain(txs)(method, params);
    res.end(JSON.stringify({ result: Array.isArray(got) ? got.map((x) => ({ ...x, memo })) : got }));
  }).listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await readBurns(names, solana(url, 1), now), { read: 451, matched: 1 });
  assert.equal(names.status('a', now).state, 'paid');
  server.removeAllListeners('request').on('request', (req, res) => { asked++; res.statusCode = 429; res.end(); });
  asked = 0;
  await assert.rejects(solana(url, 1)('getSlot', []), /429/);
  assert.equal(asked, 6, 'it gives up in the end');
  server.removeAllListeners('request').on('request', (req, res) => { asked++; res.end('null'); });
  await assert.rejects(solana(url, 1)('getSlot', []));
  assert.equal(asked, 7, 'an empty answer is an error and not a reason to go round again');
  names.close();
});

test('no name is sold while the reader is behind, and what was already ordered still counts', async () => {
  const now = Date.now(), later = now + 11 * 60_000;
  const names = createNames(':memory:');
  names.setPrice(0.0000025, now);
  assert.equal(names.tokens(now), null, 'nothing has been read yet');
  assert.equal(names.order('a', now), null);
  await readBurns(names, chain([]), now);
  const { units } = names.order('a', now);
  names.setPrice(0.0000025, later);
  await assert.rejects(readBurns(names, async () => { throw new Error('down'); }, later));
  assert.equal(names.order('b', later), null);
  assert.equal(names.status('a', later).units, units);
  await readBurns(names, chain([{ sig: 's', tx: burnTx(units, { at: later }) }]), later);
  assert.equal(names.status('a', later).state, 'paid');
  assert.ok(names.order('b', later));
  names.close();
});

test('there is no new amount while the last one could still turn out to be paid', () => {
  const now = Date.now(), end = now + 24 * HOUR, minute = 60_000;
  const names = readySation(now);
  const { units } = names.order('a', now);
  const ask = (at, read) => { names.setPrice(0.0000025, at); names.setRead(read); return names.order('a', at).state; };
  assert.equal(ask(end + minute, end - 7 * minute), 'late', 'the reader is behind');
  assert.equal(names.status('a', end + minute).state, 'none');
  assert.equal(ask(end + 9 * minute, end + 9 * minute), 'late', 'a burn can take a while to be final');
  assert.ok(names.order('b', end + 9 * minute).units, 'nobody else waits');
  assert.equal(names.burned({ units, at: end - 5 * minute, signature: 's' }), true);
  assert.equal(ask(end + 9 * minute, end + 9 * minute), 'paid');
  names.close();

  const unpaid = readySation(now);
  unpaid.order('a', now);
  unpaid.setPrice(0.0000025, end + 11 * minute);
  unpaid.setRead(end + 11 * minute);
  assert.equal(unpaid.order('a', end + 11 * minute).state, 'waiting', 'never paid, so they can ask again');
  unpaid.close();
});

test('a burn made in time still counts if the reader was behind and a new amount was asked for', () => {
  const now = Date.now(), later = now + 25 * HOUR;
  const names = readySation(now);
  const first = names.order('a', now).units;
  names.setPrice(0.000002, later);
  names.setRead(later);
  assert.notEqual(names.order('a', later).units, first);
  assert.equal(names.burned({ units: first, at: now + HOUR, signature: 's' }), true);
  assert.equal(names.status('a', later).state, 'paid');
  names.close();
});

test('a new reader stops asking for history older than its oldest order, and goes on when a time is missing', async () => {
  const now = Date.now();
  const old = Array.from({ length: 2300 }, (_, i) => ({ sig: `old${i}`, tx: burnTx(9, { at: now - 48 * HOUR }) }));
  const read = async (order, missing) => {
    const names = createNames(':memory:');
    names.setPrice(0.0000025, now);
    names.setRead(now);
    const txs = [...old];
    if (order) txs.push({ sig: 'paid', tx: burnTx(names.order('a', now).units, { at: now + HOUR }) });
    const rpc = async (method, params) => { const got = await chain(txs)(method, params); return missing && Array.isArray(got) ? got.map((x) => ({ ...x, blockTime: null })) : got; };
    const result = await readBurns(names, rpc, now + 2 * HOUR);
    assert.equal(names.cursor(), txs.at(-1).sig);
    names.close();
    return result;
  };
  assert.deepEqual(await read(false), { read: 100, matched: 0 }, 'no orders at all');
  assert.deepEqual(await read(true), { read: 100, matched: 1 });
  assert.deepEqual(await read(true, true), { read: 2301, matched: 1 });
});

test('burns from before any open order are passed over without reading each one, and a late reader still counts what was paid', async () => {
  const now = Date.now();
  const names = createNames(':memory:'); // new, or just restored, so it has no place in the history
  names.setPrice(0.0000025, now);
  const txs = Array.from({ length: 30 }, (_, i) => ({ sig: `old${i}`, tx: burnTx(9, { at: now - HOUR }) }));
  let reads = 0;
  const counted = (method, params) => { if (method === 'getTransaction') reads++; return chain(txs)(method, params); };
  assert.deepEqual(await readBurns(names, counted, now), { read: 30, matched: 0 });
  assert.deepEqual([reads, names.cursor()], [0, 'old29']);
  const { units } = names.order('a', now);
  txs.push({ sig: 'dust', tx: burnTx(1, { at: now - HOUR }) }, { sig: 'paid', tx: burnTx(units, { at: now + HOUR }) });
  assert.deepEqual(await readBurns(names, counted, now + 5 * 24 * HOUR), { read: 2, matched: 1 }, 'five days late');
  assert.equal(reads, 1);
  assert.equal(names.status('a', now).state, 'paid');
  names.close();
});

test('a price source that is down for a moment keeps the last price, and any doubt about the price drops it', () => {
  const names = createNames(':memory:'), price = createPricer();
  const p = 0.0000025, now = Date.now(), at = (i) => now + i * 60_000;
  names.setRead(at(25));
  for (let i = 0; i < 20; i++) keepPrice(names, price, [p, p], at(i));
  const tokens = Math.ceil(NAME_USD / p);
  assert.equal(names.tokens(at(19)), tokens);
  keepPrice(names, price, [p, null], at(20));
  assert.equal(names.tokens(at(20)), tokens);
  keepPrice(names, price, [undefined, p], at(28));
  assert.equal(names.tokens(at(28)), tokens);
  assert.equal(names.tokens(at(30)), null, 'but not for more than ten minutes');
  for (const bad of [[p, p * 1.2], [p * 2, p * 2]]) {
    keepPrice(names, price, [p, p], at(31));
    assert.equal(names.tokens(at(31)), tokens);
    keepPrice(names, price, bad, at(32));
    assert.equal(names.tokens(at(32)), null, 'they disagree, or it jumped');
  }
  names.close();
});

test('a transaction too new to read is skipped, so it cannot stop the ones after it', async () => {
  const now = Date.now(), names = readySation(now), { units } = names.order('a', now);
  const rpc = chain([{ sig: 's1', tx: burnTx(1) }, { sig: 's2', tx: burnTx(units, { at: now }) }]);
  const odd = (method, params) => (params[0] === 's1' ? Promise.reject(Object.assign(new Error('x'), { code: -32015 })) : rpc(method, params));
  assert.deepEqual(await readBurns(names, odd, now), { read: 2, matched: 1 });
  names.close();
});

test('no price, an old price or a late burn sells nothing', () => {
  const now = Date.now();
  const names = createNames(':memory:');
  names.setRead(now);
  assert.equal(names.order('a', now), null);
  names.setPrice(0.0000025, now - 11 * 60_000);
  assert.equal(names.tokens(now), null);
  names.setPrice(0.0000025, now);
  const { units } = names.order('a', now);
  names.setPrice(null, now);
  assert.equal(names.tokens(now), null);
  assert.equal(names.burned({ units, at: now + 25 * HOUR, signature: 's' }), false);
  assert.equal(names.status('a', now + 25 * HOUR).state, 'none');
  names.close();
});

test('thousands of orders nobody pays for leave room for a real buyer, but there is still a limit', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'names-')), 'names.db');
  const now = Date.now();
  const names = createNames(path);
  names.setPrice(0.0005, now);
  names.setRead(now);
  const db = new DatabaseSync(path); // filled in one go, since making them one at a time is slow
  db.exec('BEGIN');
  const add = db.prepare('INSERT INTO orders VALUES (?, ?, ?)');
  for (let i = 0; i < 49_999; i++) add.run(i + 1, i.toString(16).padStart(64, '0'), now);
  db.exec('COMMIT');
  db.close();
  assert.equal(names.order('a'.repeat(64), now).state, 'waiting');
  assert.equal(names.order('b'.repeat(64), now), null);
  assert.equal(names.order('a'.repeat(64), now).state, 'waiting', 'someone who already has an amount keeps it');
  names.close();
});

test('the price needs two sources that agree, an hour of history and no sudden jump', () => {
  const now = Date.now(), price = createPricer();
  const p = 0.0000025;
  for (let i = 0; i < 19; i++) assert.equal(price([p, p], now + i * 60_000), null);
  const at = now + 19 * 60_000;
  assert.equal(price([p, p], at), p);
  assert.equal(price([p, null], at), null, 'one source is down');
  assert.equal(price([p, p * 1.2], at), null, 'they disagree');
  assert.equal(price([p * 10, p * 10], at), null, 'pumped to make a name cheap');
  assert.equal(price([p * 1.2, p * 1.2], at), p, 'the middle of the hour, not the last trade');
  for (const bad of [0, -1, NaN, 'x', Infinity]) assert.equal(price([bad, bad], at), null);
  const cheap = createPricer();
  let last;
  for (let i = 0; i < 30; i++) last = cheap([1e-9, 1e-9], now + i * 60_000);
  assert.equal(last, null, 'a name would cost billions of tokens');
});

test('a restart keeps the last hour of prices, and never one from before that or from the future', () => {
  const now = Date.now(), p = 0.0000025, names = createNames(':memory:');
  let price = createPricer(names.samples(), names.setSamples);
  for (let i = 0; i < 25; i++) price([p, p], now + i * 60_000);
  price = createPricer(names.samples(), names.setSamples);
  assert.equal(price([p, p], now + 27 * 60_000), p);
  price = createPricer(names.samples(), names.setSamples);
  assert.equal(price([p, p], now + 3 * HOUR), null, 'off for hours, so it starts over');
  price = createPricer(Array.from({ length: 30 }, () => ({ at: now + HOUR, usd: p })));
  assert.equal(price([p, p], now), null, 'the clock moved back');
  names.close();
});

test('a named key keeps its place when the list is full', () => {
  const s = createStation(':memory:', undefined, 3, (sign) => sign === ann.sign);
  s.register(ann.publicKey);
  for (let i = 0; i < 40; i++) s.register(person().publicKey);
  assert.ok(s.listed(ann.publicKey));
  assert.ok(Buffer.from(s.keyOf(ann.sign)).equals(Buffer.from(ann.publicKey)));
  s.close();
});

async function online(names) {
  const station = createStation(':memory:');
  const server = createServer(station, { proxies: undefined, names }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const at = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, headers = {}) => fetch(at + path, { method: 'POST', headers: { Origin: at, ...headers }, body: body instanceof Uint8Array ? body : JSON.stringify(body) });
  return { station, at, post, close: () => { server.close(); server.closeAllConnections(); station.close(); names?.close(); } };
}

test('only the owner of a call sign can claim a name for it', async () => {
  const names = readySation();
  const { station, at, post, close } = await online(names);
  station.register(ann.publicKey);
  station.register(eve.publicKey);
  const code = claimCode(ann.seed), hash = codeHash(code);
  const order = await (await post('/api/names/order', { code: hash, name: 'nightowl' })).json();
  assert.equal(order.state, 'waiting');
  names.burned({ units: order.units, at: Date.now(), signature: 's' });
  assert.equal((await (await post('/api/names/status', { code: hash })).json()).state, 'paid');
  const claim = async (key, secretKey, name, sign, asName = name) => {
    const res = await post('/api/names/challenge', key);
    const challenge = new Uint8Array(await res.arrayBuffer());
    const id = Buffer.from(await crypto.subtle.digest('SHA-256', challenge)).toString('hex');
    const body = { id, name: asName, code, mac: answerChallenge(secretKey, challenge, name, sign, code) };
    return { body, res: await post('/api/names/claim', body) };
  };
  assert.equal((await claim(ann.publicKey, eve.secretKey, 'NIGHTOWL', ann.sign)).res.status, 403, "Eve doesn't have Ann's key");
  assert.equal((await claim(ann.publicKey, ann.secretKey, 'NIGHTOWL', ann.sign, 'NIGHTHAWK')).res.status, 403, 'the name was changed on the way');
  assert.equal((await post('/api/names/challenge', bob.publicKey)).status, 404, "Bob's key isn't listed");
  const { body, res } = await claim(ann.publicKey, ann.secretKey, 'NIGHTOWL', ann.sign);
  assert.equal(res.status, 204);
  assert.equal((await post('/api/names/claim', body)).status, 403, 'a challenge works once');
  const got = await fetch(`${at}/api/names`);
  const table = new Uint8Array(await got.arrayBuffer());
  assert.equal(readTable(table).byName.get('NIGHTOWL').sign, ann.sign);
  assert.equal((await fetch(`${at}/api/names?have=${Buffer.from(table.subarray(0, TAG_SIZE)).toString('hex')}`)).status, 204);
  assert.equal((await post('/api/names/order', { code: codeHash('q'), name: 'NIGHTOVVL' })).status, 409);
  for (const bad of [{}, { code: 'x' }, { code: hash, name: '<b>' }, null, { code: [hash], name: 'NIGHTJAR' }]) assert.equal((await post('/api/names/order', bad)).status, 400);
  assert.equal((await post('/api/names/order', { code: hash, name: 'NIGHTJAR' }, { Origin: 'https://evil.example' })).status, 403);
  const late = codeHash('late'), before = Date.now() - 24 * HOUR - 60_000;
  for (const time of [before, Date.now()]) { names.setPrice(0.0000025, time); names.setRead(time); names.order(late, time); }
  const refused = await post('/api/names/order', { code: late, name: 'NIGHTJAR' });
  assert.deepEqual([refused.status, await refused.text()], [409, 'late']);
  let last;
  for (let i = 0; i < 12; i++) last = (await post('/api/names/order', { code: codeHash(`z${i}`), name: 'NIGHTJAR' })).status;
  assert.equal(last, 429);
  close();
});

test('with names off, the station has none of it', async () => {
  const { at, post, close } = await online(null);
  assert.equal((await fetch(`${at}/api/names`)).status, 404);
  assert.equal((await post('/api/names/order', { code: codeHash('q'), name: 'NIGHTJAR' })).status, 404);
  close();
});

test('a removed name is gone for good, and a saved table can be put back', () => {
  const names = readySation(), code = codeHash('x');
  names.burned({ units: names.order(code, Date.now()).units, at: Date.now(), signature: 's' });
  names.claim('NIGHTOWL', ann.sign, code);
  const copy = names.all();
  assert.ok(names.remove('NIGHTOWL'));
  assert.equal(names.problem('NIGHTOWL'), 'taken');
  assert.equal(names.restore(copy, names.retired()), 0, 'an old copy cannot bring it back');
  const empty = createNames(':memory:');
  assert.equal(empty.restore(copy), 1);
  assert.equal(empty.restore(copy), 0);
  empty.restore([], [], [codeHash('y')]);
  assert.deepEqual(empty.paid(), [codeHash('y')]);
  assert.equal(empty.claim('BOBCAT', bob.sign, codeHash('y')), null, 'a burn paid for before the backup can still be used');
  names.close(); empty.close();
});

test('the token page says how many are left once we know, and a supply that makes no sense changes nothing', async () => {
  const names = createNames(':memory:');
  const { at, close } = await online(names);
  const page = async () => (await fetch(`${at}/token.html`)).text();
  const solanaSays = (amount, decimals = 6) => async () => ({ value: { amount, decimals } });
  assert.doesNotMatch(await page(), /How many are left/);
  await readSupply(names, solanaSays('905953383188163'), Date.UTC(2026, 11, 31, 14, 5));
  assert.match(await page(), /94,046,617 of them \(9\.4%\) have been burned, which leaves <b>905,953,383<\/b>\. We read that from Solana on December 31, 2026 at 14:05 UTC/);
  for (const bad of [solanaSays('1000000000000001'), solanaSays('-5'), solanaSays('<b>'), solanaSays(undefined), solanaSays('5', 9)]) await assert.rejects(readSupply(names, bad), /no sense/);
  assert.match(await page(), /905,953,383/);
  await close();
  const none = await online(null);
  assert.doesNotMatch(await (await fetch(`${none.at}/token.html`)).text(), /How many are left/);
  await none.close();
});

test('amounts read the way a wallet takes them', () => {
  assert.equal(formatAmount(2049283_000001), '2049283.000001');
  assert.equal(formatAmount(1_470000), '1.470000');
  assert.ok(NAMES_MAX * 1228 < 2e6);
});

test('a price that cannot be saved does not stop the program that reads burns', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'names-')), 'names.db');
  createNames(file).close();
  // Both price sites answer, and the place the price is kept is gone by then. Solana refuses everything.
  const stub = `import { DatabaseSync } from 'node:sqlite';
    globalThis.fetch = async (url) => {
      if (!/token_price|price\\/v3/.test(url)) return Response.json({ error: { code: 1 } });
      new DatabaseSync(process.env.NAMES_DB).exec('DROP TABLE IF EXISTS state');
      return Response.json({ data: { attributes: { token_prices: { '${MINT}': '0.00001' } } }, '${MINT}': { usdPrice: 0.00001 } });
    };`;
  const child = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(stub)}`, 'burns.js', 'once'], { env: { ...process.env, NAMES_DB: file, SOLANA_RPC: 'http://127.0.0.1:9' } });
  let said = '';
  child.stderr.on('data', (x) => { said += x; });
  const [code] = await once(child, 'exit');
  assert.match(said, /price not saved: no such table/);
  assert.equal(code, 0, said);
});
