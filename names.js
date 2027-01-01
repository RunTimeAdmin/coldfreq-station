// The station's side of vanity names: the table, and what's been paid but not used yet. burns.js writes the payments, server.js does the rest.
// Kept in its own file, since names are paid for and the broadcasts next to them are meant to be erased.
import { randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { NAMES_MAX, NAME_USD, ORDER_HOURS, skeleton } from './src/names.js';

const HOUR = 3600_000;
const ORDERS_MAX = 50_000; // orders are free to make, so this is high enough that a few dozen networks can't use them all up
const PRICE_AGE = 10 * 60_000; // an older price isn't used
const READ_AGE = 10 * 60_000; // no new names if the burns haven't been read for longer than this, or people would pay and see nothing happen
const CLOCKS = 5 * 60_000; // how far the chain's clock and ours can differ
const ORDERS_KEPT = 2 * ORDER_HOURS * HOUR;
const RESERVED = ['COLDFREQ', 'COLDFREAK', 'STATION', 'ADMIN', 'OPERATOR', 'SUPPORT', 'OFFICIAL', 'SECURITY', 'MODERATOR', 'RUNTIMEADMIN', 'SYSTEM', 'HELPDESK', 'ANONYMOUS', 'UNKNOWN', 'NOBODY', 'EVERYONE', 'YOURSELF', 'VERIFIED'];

// Whether a and b differ by one letter added, missing or changed, or by two neighbors swapped.
function oneSlip(a, b) {
  let start = 0, end = 0;
  while (start < a.length && a[start] === b[start]) start++;
  while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  const x = a.slice(start, a.length - end), y = b.slice(start, b.length - end);
  return (x.length < 2 && y.length < 2) || (x.length === 2 && y === x[1] + x[0]);
}

// One word per line. "word" blocks every name with it inside, "=word" only that name. # starts a comment.
export function parseBlocklist(text) {
  const words = text.split(/\r?\n/).map((s) => s.replace(/#.*/, '').trim().toUpperCase()).filter(Boolean);
  const bad = words.find((w) => !/^=?[A-Z]+$/.test(w));
  if (bad) throw new Error(`the name blocklist has a line that isn't a word: ${bad}`);
  const whole = new Set(), inside = [];
  for (const w of words) w[0] === '=' ? whole.add(skeleton(w.slice(1))) : inside.push(skeleton(w));
  const reserved = RESERVED.map(skeleton); // a near miss of these could pass for the station or for us
  inside.push(...reserved);
  return (name) => {
    const look = skeleton(name);
    return whole.has(look) || inside.some((w) => look.includes(w)) || reserved.some((w) => oneSlip(look, w));
  };
}
export const readBlocklist = (path) => parseBlocklist(readFileSync(path, 'utf8'));

export function createNames(dbPath, blocked = parseBlocklist('')) {
  const db = new DatabaseSync(dbPath);
  // secure_delete clears an order from this file when it's paid, and a payment when it's used, so the file can't tie a burn to a name.
  // A deleted journal can leave a copy on the disk until something else is written there.
  db.exec(`PRAGMA busy_timeout = 5000; PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS names (name TEXT PRIMARY KEY, sign TEXT UNIQUE NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS retired (name TEXT PRIMARY KEY) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS orders (units INTEGER PRIMARY KEY, code TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS orders_code ON orders (code);
    CREATE INDEX IF NOT EXISTS orders_at ON orders (at);
    CREATE TABLE IF NOT EXISTS paid (code TEXT PRIMARY KEY) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;`);
  const q = Object.fromEntries(Object.entries({
    all: 'SELECT name, sign FROM names ORDER BY name',
    has: 'SELECT 1 FROM names WHERE sign = ?',
    add: 'INSERT INTO names VALUES (?, ?)',
    remove: 'DELETE FROM names WHERE name = ?',
    retire: 'INSERT OR IGNORE INTO retired VALUES (?)',
    retired: 'SELECT name FROM retired',
    orderCount: 'SELECT COUNT(*) n FROM orders WHERE at > ?',
    orderFor: 'SELECT units, at FROM orders WHERE code = ? ORDER BY at DESC LIMIT 1',
    order: 'SELECT code, at FROM orders WHERE units = ?',
    addOrder: 'INSERT OR IGNORE INTO orders VALUES (?, ?, ?)',
    dropOrder: 'DELETE FROM orders WHERE units = ?',
    prune: 'DELETE FROM orders WHERE at < ?',
    oldest: 'SELECT MIN(at) at FROM orders',
    isPaid: 'SELECT 1 FROM paid WHERE code = ?',
    pay: 'INSERT OR IGNORE INTO paid VALUES (?)',
    allPaid: 'SELECT code FROM paid',
    spend: 'DELETE FROM paid WHERE code = ?',
    get: 'SELECT v FROM state WHERE k = ?',
    set: 'INSERT INTO state VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v',
  }).map(([k, sql]) => [k, db.prepare(sql)]));
  const once = (work) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };
  // Why a name can't be claimed, or null. A removed name never comes back, or its next owner would get the last one's freqs.
  const problem = (name) => {
    if (blocked(name)) return 'blocked';
    const look = skeleton(name);
    return [...q.all.all(), ...q.retired.all()].some((r) => skeleton(r.name) === look) ? 'taken' : null;
  };
  const price = (now) => {
    const { usd, at } = JSON.parse(q.get.get('price')?.v ?? '{}');
    return usd > 0 && Math.abs(now - at) < PRICE_AGE ? usd : null;
  };

  const caughtUp = (now) => Math.abs(now - Number(q.get.get('read')?.v ?? 0)) < READ_AGE;

  return {
    close: () => db.close(),
    problem,
    all: () => q.all.all(),
    has: (sign) => !!q.has.get(sign),
    // Whole tokens for a name at the last price, or null when there's no price to trust or the burn reader is behind.
    tokens(now) {
      const usd = caughtUp(now) && price(now);
      return usd ? Math.ceil(NAME_USD / usd) : null;
    },
    status(code, now) {
      if (q.isPaid.get(code)) return { state: 'paid' };
      const order = q.orderFor.get(code);
      return order && order.at > now - ORDER_HOURS * HOUR ? { state: 'waiting', units: order.units, until: order.at + ORDER_HOURS * HOUR } : { state: 'none' };
    },
    // One amount per claim code. The random millionths make it unlike any other, which is how a burn is matched to it.
    order(code, now) {
      return once(() => {
        const known = this.status(code, now);
        if (known.state !== 'none') return known;
        // Until the reader is past the end of the last amount, its burn could still turn up. With a new one they might pay twice for one name.
        const last = q.orderFor.get(code);
        if (last && Number(q.get.get('read')?.v ?? 0) < last.at + ORDER_HOURS * HOUR + 2 * CLOCKS) return { state: 'late' };
        const tokens = this.tokens(now);
        if (!tokens || q.orderCount.get(now - ORDER_HOURS * HOUR).n >= ORDERS_MAX || q.all.all().length >= NAMES_MAX) return null;
        for (let tries = 0; tries < 20; tries++) {
          if (q.addOrder.run(tokens * 1e6 + randomInt(1, 1e6), code, now).changes) return this.status(code, now);
        }
        return null;
      });
    },
    // Called for every burn, in order. The cursor moves in the same write, so a restart can't count one twice or skip one.
    burned({ units, at, signature }) {
      return once(() => {
        q.set.run('cursor', signature);
        const order = units > 0 ? q.order.get(units) : null;
        if (!order || at < order.at - CLOCKS || at > order.at + ORDER_HOURS * HOUR + CLOCKS) return false;
        q.dropOrder.run(units);
        q.pay.run(order.code);
        return true;
      });
    },
    cursor: () => q.get.get('cursor')?.v ?? null,
    // A burn from before this time can't match any order we have.
    earliest: () => (q.oldest.get().at ?? Infinity) - CLOCKS,
    // usd is null when there's no price to trust.
    setPrice: (usd, now) => { q.set.run('price', JSON.stringify({ usd, at: now })); },
    // When the burn reader last got through everything.
    setRead: (now) => { q.set.run('read', String(now)); },
    // How much of the token is left, for the token page. In millionths, like every amount here.
    supply: () => JSON.parse(q.get.get('supply')?.v ?? 'null'),
    setSupply: (units, now) => { q.set.run('supply', JSON.stringify({ units, at: now })); },
    // The last hour of prices, kept so a restart doesn't put names on hold.
    samples: () => JSON.parse(q.get.get('samples')?.v ?? '[]'),
    setSamples: (list) => { q.set.run('samples', JSON.stringify(list)); },
    // Only after a full read of the chain, so an order isn't dropped while its burn is still unread.
    prune: (now) => { q.prune.run(now - ORDERS_KEPT); },
    // The proof that the claim comes from this call sign's owner is checked in server.js. Returns null, or why not.
    claim(name, sign, code) {
      return once(() => {
        if (!q.isPaid.get(code)) return 'unpaid';
        const why = problem(name);
        if (why) return why;
        const all = q.all.all();
        if (all.some((r) => r.sign === sign)) return 'named';
        if (all.length >= NAMES_MAX) return 'full';
        q.spend.run(code);
        q.add.run(name, sign);
        return null;
      });
    },
    remove: (name) => once(() => {
      if (!q.remove.run(name).changes) return false;
      q.retire.run(name);
      return true;
    }),
    // For putting a saved table back. Skips a name or call sign that is already there.
    // A name removed since the copy was made stays removed.
    restore: (entries, retired = [], paid = []) => once(() => {
      for (const name of retired) q.retire.run(name);
      for (const code of paid) q.pay.run(code);
      return entries.filter(({ name, sign }) => {
        if (problem(name) || q.all.all().some((r) => r.sign === sign)) return false;
        q.add.run(name, sign);
        return true;
      }).length;
    }),
    retired: () => q.retired.all().map((r) => r.name),
    // Codes for burns that haven't been used on a name yet. We tell people to wait before claiming, so a backup has to keep these.
    paid: () => q.allPaid.all().map((r) => r.code),
  };
}
