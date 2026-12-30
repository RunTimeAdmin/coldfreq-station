// Finishes burns. Tokens sent to Solana's incinerator are stuck there for good, but they count in the total supply until someone tells
// the token program to burn them. It lets anyone do that. Whoever does pays Solana's fee, a few thousandths of a cent.
// The wallet that pays the fee is made here and only ever needs a little SOL. It never holds COLDFREQ, and this program can't send
// anything anywhere: the one thing it signs is a burn of what's already in the incinerator.
//   node finish-burns.js          makes the wallet if there isn't one, then burns a few times a day
//   node finish-burns.js once     one look, then stops
import { linkSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ed25519 } from '@noble/curves/ed25519.js';
import { BURN_ACCOUNT, MINT, solana } from './burns.js';

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const DECIMALS = 6;
const EVERY = 6 * 3600_000;
const RETRY = 10 * 60_000; // while there's no SOL, or Solana didn't take it
const FEE = 5000; // lamports, for one signature
const KEEP = 890_880; // Solana won't let a wallet that pays fees drop below this
const NO_ACCOUNT = -32602;
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

// Solana writes 32-byte addresses and hashes in base58.
export function fromBase58(text) {
  if (text.length > 44) throw new Error('too long for an address');
  let n = 0n;
  for (const ch of text) {
    const digit = ALPHABET.indexOf(ch);
    if (digit < 0) throw new Error('not base58');
    n = n * 58n + BigInt(digit);
  }
  if (n >> 256n) throw new Error('too long for an address');
  return Buffer.from(n.toString(16).padStart(64, '0'), 'hex');
}
export function toBase58(bytes) {
  let n = BigInt(`0x${Buffer.from(bytes).toString('hex')}`), out = '';
  for (; n; n /= 58n) out = ALPHABET[Number(n % 58n)] + out;
  for (const b of bytes) { if (b) break; out = `1${out}`; } // each zero byte in front is a 1
  return out;
}

// A signed transaction with one instruction in it: BurnChecked, from the incinerator's account, for this token.
export function burnTransaction(secret, blockhash, units) {
  const amount = Buffer.alloc(8);
  amount.writeBigUInt64LE(BigInt(units));
  const message = Buffer.concat([
    Buffer.from([1, 0, 1]), // one signature, and the last account is only read
    Buffer.from([4]), ed25519.getPublicKey(secret), fromBase58(BURN_ACCOUNT), fromBase58(MINT), fromBase58(TOKEN_PROGRAM),
    fromBase58(blockhash),
    Buffer.from([1, 3, 3, 1, 2, 0, 10, 15]), amount, Buffer.from([DECIMALS]), // BurnChecked is number 15
  ]);
  return Buffer.concat([Buffer.from([1]), ed25519.sign(message, secret), message]).toString('base64');
}

// Burns whatever is waiting. Returns { state, units }, where state is 'nothing', 'no sol', 'burned' or 'unsure'.
export async function finishBurns(rpc, secret, wait = 3000) {
  // The account isn't there until the first send, and it could be closed while it's empty.
  const held = await rpc('getTokenAccountBalance', [BURN_ACCOUNT, { commitment: 'finalized' }]).catch((e) => { if (e.code === NO_ACCOUNT) return null; throw e; });
  const units = held?.value.amount ?? '0';
  if (!/^\d{1,16}$/.test(units)) throw new Error('Solana sent a balance that makes no sense');
  if (units === '0') return { state: 'nothing', units };
  const { value: lamports } = await rpc('getBalance', [toBase58(ed25519.getPublicKey(secret))]);
  if (lamports < KEEP + FEE) return { state: 'no sol', units };
  const { value: { blockhash } } = await rpc('getLatestBlockhash', [{ commitment: 'finalized' }]);
  // Solana tries it out first and refuses it here if it would fail, so that costs nothing.
  const id = await rpc('sendTransaction', [burnTransaction(secret, blockhash, units), { encoding: 'base64' }]);
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, wait));
    const { value: [status] } = await rpc('getSignatureStatuses', [[id]]);
    if (status?.err) throw new Error('Solana refused the burn');
    if (status && status.confirmationStatus !== 'processed') return { state: 'burned', units, id };
  }
  return { state: 'unsure', units, id }; // it may still land. If it doesn't, the next round burns the same tokens
}

// The key for the wallet that pays the fee. Never made over an existing one, or its SOL would be lost.
export function feeWallet(path) {
  // Written in full under another name first, so a full disk can't leave half a key behind. A link never replaces a file.
  const fresh = `${path}.new`;
  rmSync(fresh, { force: true });
  writeFileSync(fresh, Buffer.from(ed25519.utils.randomSecretKey()).toString('hex'), { mode: 0o600, flush: true });
  try {
    linkSync(fresh, path);
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  } finally {
    rmSync(fresh, { force: true });
  }
  const text = readFileSync(path, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(text)) throw new Error("the fee wallet's key file is damaged");
  return Buffer.from(text, 'hex');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const address = process.env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com';
  if (!URL.canParse(address)) throw new Error("SOLANA_RPC isn't a web address"); // said here, since fetch would print it, key and all
  const rpc = solana(address);
  const secret = feeWallet(process.env.BURN_KEY || fileURLToPath(new URL('./data/fee-wallet', import.meta.url)));
  console.log(`fee wallet: ${toBase58(ed25519.getPublicKey(secret))}`);
  let said;
  for (;;) {
    let state = 'failed';
    try {
      const done = await finishBurns(rpc, secret);
      state = done.state;
      if (state === 'burned') console.log(`burned ${Number(done.units) / 10 ** DECIMALS} COLDFREQ: ${done.id}`);
      else if (state === 'unsure') console.error(`sent a burn, but can't tell if it landed: ${done.id}`);
      else if (state !== said) console.log(state === 'no sol' ? 'tokens are waiting, but the fee wallet has no SOL. Send it 0.02.' : 'nothing waiting');
    } catch (err) { console.error('burns not finished:', err.message); }
    said = state;
    if (process.argv[2] === 'once') break;
    await new Promise((r) => setTimeout(r, state === 'burned' || state === 'nothing' ? EVERY : RETRY));
  }
}
