import test from 'node:test';
import assert from 'node:assert/strict';
import { closeVault, newLock, openVault } from '../src/vault.js';

const data = { seed: 'SECRET-SEED', inbox: [{ slot: 1, id: 'a', text: 'meet at noon 🚢' }], erased: [] };
const lock = await newLock('four plain test words');
const vault = closeVault(lock, data);

test('the right passphrase opens the vault, a wrong one does not', async () => {
  assert.deepEqual((await openVault('four plain test words', vault)).data, data);
  assert.equal(await openVault('four plain test word', vault), null);
});

test('nothing readable is stored', () => {
  const saved = JSON.stringify(vault);
  for (const word of ['SECRET', 'noon', Buffer.from('SECRET').toString('hex')]) assert.ok(!saved.includes(word));
});

test('a changed vault does not open', async () => {
  const box = (vault.box[0] === '0' ? '1' : '0') + vault.box.slice(1);
  assert.equal(await openVault('four plain test words', { ...vault, box }), null);
  assert.equal(await openVault('four plain test words', {}), null);
});

test('every save uses a new nonce and still opens', async () => {
  const again = closeVault(lock, data);
  assert.notEqual(again.nonce, vault.nonce);
  assert.deepEqual((await openVault('four plain test words', again)).data, data);
});

test('accented letters typed two ways are the same passphrase', async () => {
  const v = closeVault(await newLock('caf\u00e9 au lait please'), data);
  assert.ok(await openVault('cafe\u0301 au lait please', v));
});
