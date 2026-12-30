// Finishing burns: the transaction says only what it should, and the program copes with an empty wallet, no account and a slow chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ed25519 } from '@noble/curves/ed25519.js';
import { BURN_ACCOUNT, MINT } from '../burns.js';
import { burnTransaction, feeWallet, finishBurns, fromBase58, toBase58 } from '../finish-burns.js';

const secret = ed25519.utils.randomSecretKey();
const HASH = toBase58(Buffer.alloc(32, 7));

test('addresses read and write the way Solana does it', () => {
  for (const a of [MINT, BURN_ACCOUNT, '11111111111111111111111111111111', '1nc1nerator11111111111111111111111111111111']) assert.equal(toBase58(fromBase58(a)), a);
  assert.throws(() => fromBase58('0OIl'));
  assert.throws(() => fromBase58('z'.repeat(45)));
});

test("a burn is signed by the fee wallet and names only the incinerator's account and this token", () => {
  const tx = Buffer.from(burnTransaction(secret, HASH, '1473910'), 'base64');
  const message = tx.subarray(65), key = Buffer.from(ed25519.getPublicKey(secret));
  const nodeKey = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key]), format: 'der', type: 'spki' });
  assert.ok(verify(null, message, nodeKey, tx.subarray(1, 65)));
  const accounts = [0, 1, 2, 3].map((i) => toBase58(message.subarray(4 + i * 32, 36 + i * 32)));
  assert.deepEqual(accounts, [toBase58(key), BURN_ACCOUNT, MINT, 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA']);
  assert.equal(message.subarray(-17).toString('hex'), `0103030102000a0f${'767d160000000000'}06`);
  assert.equal(message.length, 3 + 1 + 4 * 32 + 32 + 17);
});

const chain = ({ amount = '1473910', lamports = 1e6, statuses = [null, { err: null, confirmationStatus: 'confirmed' }], account = true } = {}) => {
  const sent = [];
  const rpc = async (method, params) => {
    if (method === 'getTokenAccountBalance') { if (!account) throw Object.assign(new Error('x'), { code: -32602 }); return { value: { amount } }; }
    if (method === 'getBalance') return { value: lamports };
    if (method === 'getLatestBlockhash') return { value: { blockhash: HASH } };
    if (method === 'sendTransaction') { sent.push(params[0]); return 'id'; }
    if (method === 'getSignatureStatuses') return { value: [statuses.length > 1 ? statuses.shift() : statuses[0]] };
    throw new Error(method);
  };
  return { rpc, sent };
};

test('it burns everything that is waiting, and nothing when there is no reason to', async () => {
  let c = chain();
  assert.deepEqual(await finishBurns(c.rpc, secret, 0), { state: 'burned', units: '1473910', id: 'id' });
  assert.deepEqual(c.sent, [burnTransaction(secret, HASH, '1473910')]);
  for (const [setup, state] of [[{ amount: '0' }, 'nothing'], [{ account: false }, 'nothing'], [{ lamports: 4999 }, 'no sol'], [{ lamports: 895_879 }, 'no sol']]) {
    c = chain(setup);
    assert.equal((await finishBurns(c.rpc, secret, 0)).state, state);
    assert.equal(c.sent.length, 0);
  }
  assert.equal((await finishBurns(chain({ statuses: [null] }).rpc, secret, 0)).state, 'unsure');
  await assert.rejects(finishBurns(chain({ statuses: [{ err: { x: 1 } }] }).rpc, secret, 0));
  await assert.rejects(finishBurns(chain({ amount: '-5' }).rpc, secret, 0));
});

test('the fee wallet is made once and never replaced', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'fee-')), 'key');
  const first = feeWallet(path);
  assert.equal(first.length, 32);
  assert.deepEqual(feeWallet(path), first);
  assert.equal(readFileSync(path, 'utf8'), first.toString('hex'));
  assert.deepEqual(readdirSync(join(path, '..')), ['key']);
  writeFileSync(path, 'oops');
  assert.throws(() => feeWallet(path), /damaged/);
  assert.equal(readFileSync(path, 'utf8'), 'oops');
});
