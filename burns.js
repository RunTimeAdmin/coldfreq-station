// Reads public things about the token: burns that pay for vanity names, what it costs, and how much is left. It runs next to the station as its own
// program, so if it breaks or Solana is down, broadcasts carry on and names just wait. It holds no keys and can't move anything.
//   node burns.js          keeps going
//   node burns.js once     one look, then stops
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createNames } from './names.js';
import { SUPPLY_AT_LAUNCH } from './pages.js';
import { NAME_USD } from './src/names.js';

export const MINT = '8dVr1wWY1Hz6t1GJP7pJTxKzYkpRScM8t3WXoaNFbond';
// Where a send of that token to the incinerator lands. It follows from the two addresses, and it's made by the first send.
export const BURN_ACCOUNT = 'Dv3DZMxRrkD6ufbGAKqYgQNTS919pTMLQ4EC44NKKbbq';
const EVERY = 60_000;
const SUPPLY_EVERY = 10 * 60_000;
const PAGE = 100; // each entry carries its transaction's memo, which can be many KB of JSON, and a page has to fit in REPLY_MAX
const REPLY_MAX = 5e6;
const RETRY_WAIT = 5000, RETRIES = 5; // for when Solana is busy or doesn't answer
const TX_VERSION = 1; // the newest kind of transaction we read
const TOO_NEW = -32015; // Solana's answer for a newer one
// A price is only used when two sources agree, it's near the last hour's middle, and there's been a while to learn that middle.
const APART = 0.1;
const JUMP = 0.3;
const SAMPLES_MIN = 20;
const HOUR = 3600_000;
const TOKENS_MIN = 10_000, TOKENS_MAX = 50_000_000; // for one name. Outside this something is wrong, or the price needs a person to look.

const SOURCES = [
  [`https://api.geckoterminal.com/api/v2/simple/networks/solana/token_price/${MINT}`, (x) => x?.data?.attributes?.token_prices?.[MINT]],
  [`https://lite-api.jup.ag/price/v3?ids=${MINT}`, (x) => x?.[MINT]?.usdPrice],
];

async function getJson(url, options) {
  const res = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
  const text = await res.text();
  if (text.length > REPLY_MAX) throw new Error(`${new URL(url).hostname} sent too much`);
  return JSON.parse(text);
}

export const solana = (url, wait = RETRY_WAIT) => async (method, params) => {
  const options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) };
  let reply;
  // Giving up at once would throw away the pages read so far, and a long list might never be finished.
  for (let tries = 0; reply === undefined; tries++) {
    try { reply = await getJson(url, options); } catch (err) {
      if (tries === RETRIES) throw err;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  const { result, error } = reply;
  if (error) throw Object.assign(new Error(`Solana answered ${error.code}`), { code: error.code });
  return result;
};

// How many units one transaction added to the burn account. A failed one added none.
export function unitsBurned(tx, account = BURN_ACCOUNT, mint = MINT) {
  if (!tx?.meta || tx.meta.err) return 0;
  const place = tx.transaction.message.accountKeys.findIndex((k) => (k.pubkey ?? k) === account);
  const held = (list) => Number(list?.find((b) => b.accountIndex === place && b.mint === mint)?.uiTokenAmount.amount ?? 0);
  return place < 0 ? 0 : Math.max(0, held(tx.meta.postTokenBalances) - held(tx.meta.preTokenBalances));
}

// Every burn since the last one we saw, oldest first. If anything can't be read it stops there and picks up from it next time.
export async function readBurns(names, rpc, now = Date.now(), account = BURN_ACCOUNT, mint = MINT) {
  const until = names.cursor() ?? undefined;
  const fresh = [];
  for (let before; ;) {
    const page = await rpc('getSignaturesForAddress', [account, { limit: PAGE, commitment: 'finalized', ...(until && { until }), ...(before && { before }) }]);
    fresh.push(...page.map(({ signature, err, blockTime }) => ({ signature, err, blockTime }))); // without the memos, which could fill the memory
    // Anything older than our oldest order can't be a payment for one.
    const last = page.at(-1);
    if (page.length < PAGE || (last.blockTime && last.blockTime * 1000 < names.earliest())) break;
    before = last.signature;
  }
  // Reading each one takes a request, and a new or restored table has the whole history to get past. Going by the orders and not by
  // a number of days means a payment still counts after this has been down for a while.
  const earliest = names.earliest();
  let matched = 0;
  for (const { signature, err, blockTime } of fresh.reverse()) {
    let units = 0, at = 0;
    if (!err && !(blockTime && blockTime * 1000 < earliest)) {
      const tx = await rpc('getTransaction', [signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: TX_VERSION }]).catch((e) => { if (e.code === TOO_NEW) return TOO_NEW; throw e; });
      // Stopping at one we can't read would stop every later burn too, so a person has to look at it. It's public anyway.
      if (tx === TOO_NEW) console.error(`skipped a transaction this can't read: ${signature}`);
      else if (!tx?.blockTime) throw new Error('Solana left out a transaction');
      else { units = unitsBurned(tx, account, mint); at = tx.blockTime * 1000; }
    }
    if (names.burned({ units, at, signature })) matched++;
  }
  names.prune(now);
  names.setRead(now);
  return { read: fresh.length, matched };
}

export async function readSupply(names, rpc, now = Date.now()) {
  const { value: { amount, decimals } } = await rpc('getTokenSupply', [MINT, { commitment: 'finalized' }]);
  if (!/^\d{1,16}$/.test(amount) || decimals !== 6 || Number(amount) > SUPPLY_AT_LAUNCH) throw new Error('Solana sent a supply that makes no sense');
  names.setSupply(Number(amount), now);
}

// samples is the last hour of { at, usd }, and save gets the new list each time.
export function createPricer(samples = [], save = () => {}) {
  // Returns the price to use, or null.
  return (prices, now) => {
    const good = prices.map(Number).filter((p) => Number.isFinite(p) && p > 0);
    if (good.length < 2 || Math.max(...good) / Math.min(...good) - 1 > APART) return null;
    const usd = good.reduce((a, b) => a + b) / good.length;
    samples = [...samples.filter((s) => s.at > now - HOUR && s.at < now), { at: now, usd }];
    save(samples);
    if (samples.length < SAMPLES_MIN) return null;
    const middle = samples.map((s) => s.usd).sort((a, b) => a - b)[Math.floor(samples.length / 2)];
    const tokens = NAME_USD / middle;
    return Math.abs(usd / middle - 1) <= JUMP && tokens >= TOKENS_MIN && tokens <= TOKENS_MAX ? middle : null;
  };
}

// A source that didn't answer says nothing about the price, so the last one stands until it's too old. When both answered
// and there's still no price to trust, names stop selling at once.
export function keepPrice(names, pricer, prices, now) {
  const usd = pricer(prices, now);
  if (usd || prices.every((p) => p != null)) names.setPrice(usd, now);
}

export const readPrices = () => Promise.all(SOURCES.map(([url, pick]) => getJson(url).then(pick, () => null)));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(new URL('./data/', import.meta.url), { recursive: true });
  const names = createNames(process.env.NAMES_DB || fileURLToPath(new URL('./data/names.db', import.meta.url)));
  const address = process.env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com';
  if (!URL.canParse(address)) throw new Error("SOLANA_RPC isn't a web address"); // said here, since fetch would print it, key and all
  const rpc = solana(address);
  const pricer = createPricer(names.samples(), names.setSamples);
  // Separate loops, so a slow chain can't make the price go stale.
  const loop = async (work, every = EVERY) => {
    for (;;) {
      await work();
      if (process.argv[2] === 'once') return;
      await new Promise((r) => setTimeout(r, every));
    }
  };
  // shortcut: one request per transaction, so cheap sends to the burn account can delay real ones. Read several at a time if that happens.
  await Promise.all([
    loop(async () => {
      try {
        const { read, matched } = await readBurns(names, rpc);
        if (read) console.log(`${read} new on the burn account, ${matched} matched`); // never the amount
      } catch (err) { console.error('burns not read:', err.message); }
    }),
    loop(async () => {
      try { keepPrice(names, pricer, await readPrices(), Date.now()); } catch (err) { console.error('price not saved:', err.message); }
    }),
    loop(async () => {
      try { await readSupply(names, rpc); } catch (err) { console.error('supply not read:', err.message); }
    }, SUPPLY_EVERY),
  ]);
  names.close();
}
