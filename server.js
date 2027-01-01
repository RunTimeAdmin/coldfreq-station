import http from 'node:http';
import { createHash, createPublicKey, diffieHellman, generateKeyPairSync, randomInt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { createNames, readBlocklist } from './names.js';
import { createHolds, createLimits, parseProxies, visitorAddress } from './limits.js';
import { isOurs, readStation, theirPages, withSupply } from './pages.js';
import { PACKET_SIZE, PUBLIC_KEY_SIZE, SLOT_SECONDS, callSign, decoy, fingerprint } from './src/crypto.js';
import { cleanHandle, rosterProof, validHandle } from './src/exercise.js';
import { DAYS_AHEAD, DAY_POST_SIZE, dayAt, dayId, daysProof, packDayTable, readDayPost } from './src/day-keys.js';
import { PER_SLOT_MAX, packSlot, slotSize } from './src/feed.js';
import { readGames } from './src/games.js';
import { TAG_SIZE, claimMac, cleanName, codeHash, makeChallenge, packTable } from './src/names.js';
import { DEFAULT_POW_BITS, POW_BITS_MAX, verifyPow } from './src/pow.js';

const KEEP_SLOTS = (24 * 3600) / SLOT_SECONDS;
export const PER_SLOT = 5; // broadcasts in every slot, messages or not
export const PER_SLOT_BUSY = PER_SLOT_MAX; // while people are told there's a wait. The page won't take more.
const QUEUE_MAX = 500;
const CROWDED = 100; // waiting messages. Past this, SEND_CROWDED keeps places for people who haven't sent lately.
const PACKED = 250; // Past this, SEND_PACKED does the same for people who haven't sent today.
// Senders download the whole call sign list, so the station never learns who they want. It comes in blocks, and a page that's
// still open only gets the ones that changed. A full list is 24 MB. The page accepts up to KEY_BLOCKS_MAX blocks.
// Extensions up to 0.1.8 only take 40, so they stop working past 10,000 keys.
const KEYS_MAX = 20_000;
const KEY_BLOCK = 250;
const SIGN_UP_WAIT = 50; // milliseconds. New call signs that arrive within this time are saved together, and so are daily keys.
// [messages waiting, minutes]. What the page warns people about before they send. About ten a minute air then, in random order.
// Only these rough steps, and only every WAIT_EVERY slots. An exact or live count would show how many packets in each slot were real.
const WAITS = [[200, 30], [25, 10]];
const WAIT_EVERY = 10;
const FEED_PAGE = 250; // packets, about 535 KB: 50 slots, or 25 busy ones. The page gives each request 15 seconds.
const RECENT = 10; // slots. Open pages ask for the newest one and new visitors for the last 10, so those replies are kept in memory.

const MINUTE = 60_000;
const REQUESTS = { name: 'request', max: 3000, window: 10 * MINUTE };
const DOWNLOADS = { name: 'bytes', max: 150e6, window: 10 * MINUTE };
// Bytes on their way out at once, for one network and for everyone. The station has 512 MB of memory.
const HOLD_NETWORK = 20e6;
const HOLD_STATION = 150e6;
// How long a visitor may take over one reply. The page itself gives up on broadcasts and keys after 15 seconds.
const READ_MAX = 20_000;
// About five messages a minute air. The hourly rule stops one or two networks keeping the queue crowded,
// the crowded rule stops a few dozen keeping it full, and the packed rule stops several hundred.
// Two at once, because a two-person message is two packets.
const SEND = [{ name: 'send', max: 10, window: 10 * MINUTE }, { name: 'send-hour', max: 30, window: 60 * MINUTE }];
const SEND_CROWDED = { name: 'send-crowded', max: 2, window: 60 * MINUTE };
const SEND_PACKED = { name: 'send-packed', max: 2, window: 12 * 60 * MINUTE };
const EXERCISE = [{ name: 'exercise', max: 3, window: 10 * MINUTE }, { name: 'exercise-day', max: 5, window: 24 * 60 * MINUTE }];
const ROSTER_MAX = 50; // names per exercise
// Asking what a burn should be, and claiming the name. Checking on a payment only counts as a request.
const ORDER = [{ name: 'order', max: 10, window: 10 * MINUTE }, { name: 'order-day', max: 40, window: 24 * 60 * MINUTE }];
const CLAIM = [{ name: 'claim', max: 10, window: 10 * MINUTE }, { name: 'claim-day', max: 40, window: 24 * 60 * MINUTE }];
// Each unlock hands over the daily keys, which takes two requests. Only the first of them counts here.
const DAYS = [{ name: 'days', max: 20, window: 10 * MINUTE }, { name: 'days-day', max: 200, window: 24 * 60 * MINUTE }];
const CHALLENGE_AGE = 2 * MINUTE;
const CHALLENGES_MAX = 1000;
const TABLE_AGE = MINUTE; // how old the tables of names and daily keys that we send can be
const REGISTER = [{ name: 'key', max: 5, window: 10 * MINUTE }, { name: 'key-day', max: 20, window: 24 * 60 * MINUTE }];

// The names this station answers to, which stops other sites posing as it. HOSTNAMES adds the public ones.
const LOCAL = ['localhost', '127.0.0.1'];
export const parseHosts = (text = '') => new Set([...LOCAL, ...text.toLowerCase().split(',').map((s) => s.trim()).filter(Boolean)]);
// Our browser extension, by ID. A web page can't fake this Origin.
const EXTENSIONS = new Set(['chrome-extension://afjjdciciammnefpenoomhkgakecphob']);
// Firefox gives each install an ID of its own, and we don't want to know it. So there the extension takes Origin off and sends X-ColdFreq.
// A web page can't: browsers put Origin on its POSTs, and ask us before letting another site add a header. We never say yes.
const fromExtension = ({ origin, 'x-coldfreq': mark }) => EXTENSIONS.has(origin) || (origin === undefined && mark === '1');

const PUBLIC = new URL('./public/', import.meta.url);
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', wav: 'audio/wav', woff2: 'font/woff2', svg: 'image/svg+xml', png: 'image/png', txt: 'text/plain', xml: 'application/xml', webmanifest: 'application/manifest+json' };
const FILES = new Set(['index.html', 'guide.html', 'token.html', 'privacy.html', 'terms.html', 'contact.html', 'robots.txt', 'sitemap.xml', 'share.png', 'app.js', 'worker.js', 'style.css', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'app.webmanifest', 'fonts/display.woff2', 'fonts/body.woff2', 'fonts/mono.woff2',
  ...['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'break', 'end', 'intro', 'preamble'].flatMap((n) => ['', 'robot/', 'chip/'].map((v) => `voice/${v}${n}.wav`))]);
// Browsers may keep fonts and voice clips for a week, so give one a new name if it changes. Never let them keep pages or code: fixes have to reach everyone.
const kept = (file) => (/^(fonts|voice)\//.test(file) ? { 'Cache-Control': 'max-age=604800' } : {});
const NOT_FOUND = readFileSync(new URL('404.html', PUBLIC));
const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), display-capture=()', // the page uses none of these
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin', // or a site that opened ours could change the address, and with it who a message goes to
  'Cache-Control': 'no-store',
};

export const slotAt = (ms) => Math.floor(ms / 1000 / SLOT_SECONDS);

function shuffled(n) {
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

// Whether a message can be locked to this key. It refuses what seal() would, but takes a small part of the time,
// because Node does the X25519 half itself.
const ours = generateKeyPairSync('x25519').privateKey;
export function usableKey(key) {
  try {
    ml_kem768.encapsulate(key.subarray(0, -32));
    const x = Buffer.from(key.subarray(-32)).toString('base64url');
    diffieHellman({ privateKey: ours, publicKey: createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'X25519', x } }) });
    return true;
  } catch {
    return false;
  }
}

// isNamed says which call signs have a vanity name. Their keys keep their place in a full list, since the name is no use without one.
export function createStation(dbPath, holdBack = () => randomInt(2) === 0, keysMax = KEYS_MAX, isNamed = () => false) {
  const db = new DatabaseSync(dbPath);
  // The queue holds no time and no sender. secure_delete clears a row from this file once it has aired.
  // SQLite's journal held a copy and is deleted without being cleared, so someone with the disk might still find it. They couldn't open it.
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON;');
  // The older formats' tables, whose packets can't be read any more. If the format changes again, give these new names too,
  // so the last version can still start if you have to go back to it.
  db.exec('DROP TABLE IF EXISTS aired; DROP TABLE IF EXISTS queue; DROP TABLE IF EXISTS aired2; DROP TABLE IF EXISTS queue2;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS aired3 (slot INTEGER NOT NULL, place INTEGER NOT NULL, id BLOB UNIQUE NOT NULL, packet BLOB NOT NULL, PRIMARY KEY (slot, place));
    CREATE TABLE IF NOT EXISTS queue3 (id BLOB PRIMARY KEY, packet BLOB NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS keys (sign TEXT PRIMARY KEY, key BLOB NOT NULL) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS roster (ex TEXT NOT NULL, handle TEXT NOT NULL COLLATE NOCASE, at INTEGER NOT NULL, PRIMARY KEY (ex, handle)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS days (sign TEXT PRIMARY KEY, who BLOB NOT NULL, first INTEGER NOT NULL, keys BLOB NOT NULL) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS drop_days AFTER DELETE ON keys BEGIN DELETE FROM days WHERE sign = OLD.sign; END;`);
  const q = Object.fromEntries(Object.entries({
    queued: 'SELECT COUNT(*) n FROM queue3',
    pick: 'SELECT id, packet FROM queue3 LIMIT 1 OFFSET ?',
    drop: 'DELETE FROM queue3 WHERE id = ?',
    onAir: 'SELECT 1 FROM aired3 WHERE slot = ? LIMIT 1',
    seen: 'SELECT 1 FROM aired3 WHERE id = ?',
    air: 'INSERT INTO aired3 VALUES (?, ?, ?, ?)',
    prune: 'DELETE FROM aired3 WHERE slot <= ?',
    enqueue: 'INSERT OR IGNORE INTO queue3 VALUES (?, ?)',
    counts: 'SELECT slot, COUNT(*) n FROM aired3 WHERE slot > ? GROUP BY slot ORDER BY slot LIMIT ?',
    feed: 'SELECT slot, packet FROM aired3 WHERE slot > ? AND slot <= ? ORDER BY slot, place',
    hasKey: 'SELECT 1 FROM keys WHERE sign = ?',
    dropKey: 'DELETE FROM keys WHERE sign = ?',
    keyOf: 'SELECT key FROM keys WHERE sign = ?',
    addKey: 'INSERT INTO keys VALUES (?, ?)',
    keys: 'SELECT sign, key FROM keys',
    daysOf: 'SELECT first, keys FROM days WHERE sign = ?',
    setDays: 'INSERT OR REPLACE INTO days VALUES (?, ?, ?, ?)',
    dropDays: 'DELETE FROM days WHERE first <= ?',
    daysAt: 'SELECT who, substr(keys, (? - first) * 32 + 1, 32) key FROM days WHERE first <= ? AND first > ? ORDER BY who',
    rosterCount: 'SELECT COUNT(*) n FROM roster WHERE ex = ?',
    hasRoster: 'SELECT 1 FROM roster WHERE ex = ? AND handle = ?',
    addRoster: 'INSERT OR IGNORE INTO roster VALUES (?, ?, ?)',
    dropRoster: 'DELETE FROM roster WHERE ex = ? AND handle = ?',
    roster: 'SELECT handle, at FROM roster WHERE ex = ? ORDER BY at',
  }).map(([k, sql]) => [k, db.prepare(sql)]));

  // Every listed call sign and its key. The place here picks the block, so nobody can choose which block they land in.
  const listed = q.keys.all();
  const blocks = []; // each one built once and reused until a key in it changes
  const changed = (place) => { delete blocks[Math.floor(place / KEY_BLOCK)]; };
  const blockAt = (i) => {
    if (blocks[i] || i * KEY_BLOCK >= listed.length) return blocks[i];
    const part = listed.slice(i * KEY_BLOCK, (i + 1) * KEY_BLOCK).sort((a, b) => (a.sign < b.sign ? -1 : 1)); // sorted, which hides who joined first
    const body = Buffer.concat(part.map((r) => r.key));
    return (blocks[i] = { body, tag: createHash('sha256').update(body).digest().subarray(0, 16) });
  };

  // Every open page asks for the newest slot at the same moment. Each of these replies is built once and reused until the next slot airs.
  // Only for the last few slots, or asking for every other one would fill the memory.
  let newest = 0;
  let wait = null;
  const recent = new Map(); // since -> reply
  // Whole slots, up to FEED_PAGE packets: the last slot that fits, and the size of the reply.
  const pageFrom = (since) => {
    let last = since, packets = 0, size = 0;
    for (const { slot, n } of q.counts.all(since, FEED_PAGE)) {
      if ((packets += n) > FEED_PAGE) break;
      last = slot;
      size += slotSize(n);
    }
    return { last, size };
  };
  const buildFeed = (since) => {
    const slots = new Map();
    for (const { slot, packet } of q.feed.all(since, pageFrom(since).last)) slots.set(slot, [...(slots.get(slot) ?? []), packet]);
    return Buffer.concat([...slots].map(([slot, packets]) => packSlot(slot, packets)));
  };
  const recentFeed = (since) => {
    if (since < newest - RECENT || since > newest) return null;
    if (!recent.has(since)) recent.set(since, buildFeed(since));
    return recent.get(since);
  };

  return {
    close: () => db.close(),
    // The same number of packets every slot, messages or not, and more while there's a wait. That follows the step everyone is
    // told, so the number says nothing new. Picking at random hides the order messages arrived in.
    // Each place airs a decoy half the time even when messages wait. Otherwise anyone who kept the queue full
    // would know every packet that wasn't theirs was real. Making them first keeps the timing equal.
    air(slot) {
      newest = slot;
      recent.clear();
      if (wait === null || slot % WAIT_EVERY === 0) {
        const n = q.queued.get().n;
        wait = WAITS.find(([least]) => n >= least)?.[1] ?? 0;
      }
      if (q.onAir.get(slot)) return;
      const packets = Array.from({ length: wait ? PER_SLOT_BUSY : PER_SLOT }, decoy);
      db.exec('BEGIN IMMEDIATE'); // waits its turn if roster.js is writing. A plain BEGIN that reads first fails instead.
      try {
        // In random order. A short queue runs out partway, and the first place is the one read aloud.
        for (const place of shuffled(packets.length)) {
          const n = q.queued.get().n;
          const row = n && !holdBack() ? q.pick.get(randomInt(n)) : null;
          const packet = row?.packet ?? packets[place];
          q.air.run(slot, place, row?.id ?? fingerprint(packet), packet);
          if (row) q.drop.run(row.id);
        }
        q.prune.run(slot - KEEP_SLOTS);
        // Daily keys that are over still say when somebody last unlocked. A day late, in case the clock was a little fast.
        q.dropDays.run(dayAt(slot * SLOT_SECONDS * 1000) - DAYS_AHEAD - 1);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    waiting: () => q.queued.get().n,
    wait: () => wait ?? 0,
    send(packet) {
      const id = fingerprint(packet);
      if (q.seen.get(id)) return 409;
      if (q.queued.get().n >= QUEUE_MAX) return 503;
      q.enqueue.run(id, packet);
      return 202;
    },
    listed: (key) => Boolean(q.hasKey.get(callSign(key))),
    keyOf: (sign) => q.keyOf.get(sign)?.key,
    // Once the list is full, a new key takes the place of a random one, so nobody can lock newcomers out by filling it.
    // Going by age would mean recording visits. Whoever was dropped is listed again the next time they unlock.
    register(key) { return this.registerAll([key])[0]; },
    // All in one write, since each write holds up everyone else. Returns a status for each key.
    registerAll(keys) {
      const all = keys.map((key) => ({ key, sign: callSign(key) }));
      const status = all.map(({ key, sign }) => (q.hasKey.get(sign) || usableKey(key) ? 204 : 400));
      const fresh = all.filter(({ sign }, i) => status[i] === 204 && !q.hasKey.get(sign));
      if (!fresh.length) return status;
      const placed = new Map(); // place -> its new key. The list in memory only changes once the write has worked.
      let size = listed.length;
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const entry of fresh) {
          if (q.hasKey.get(entry.sign)) continue; // twice in the same group
          let place = size < keysMax ? size++ : randomInt(size);
          const at = () => placed.get(place) ?? listed[place];
          for (let tries = 0; at() && isNamed(at().sign) && tries < 100; tries++) place = randomInt(size);
          const old = at();
          if (old) q.dropKey.run(old.sign);
          q.addKey.run(entry.sign, entry.key);
          placed.set(place, entry);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      for (const [place, entry] of placed) {
        listed[place] = entry;
        changed(place);
      }
      return status;
    },
    // People's daily keys, from first on, all in one write. Returns a status for each: 404 if the call sign isn't listed.
    setDays(all) {
      const status = all.map(({ sign }) => (q.hasKey.get(sign) ? 204 : 404));
      const fresh = all.filter(({ sign, first, keys }, i) => {
        const old = status[i] === 204 && q.daysOf.get(sign);
        return status[i] === 204 && (old?.first !== first || !Buffer.from(old.keys).equals(keys));
      });
      if (!fresh.length) return status;
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const { sign, first, keys } of fresh) q.setDays.run(sign, dayId(q.keyOf.get(sign).key), first, keys);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return status;
    },
    // Only that day's keys. The ones for later days stay here.
    daysAt: (day) => q.daysAt.all(day, day, day - DAYS_AHEAD),
    // Adds saved keys while there's room, all in one write, and returns how many of them are listed.
    // Never in place of a key that's there already, or a full list would drop some of what it just restored.
    // The keys were checked when they were first added. Doing it again would take minutes for a full list.
    restore(keys) {
      let n = 0;
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const key of keys) {
          const sign = callSign(key);
          if (!q.hasKey.get(sign)) {
            if (listed.length >= keysMax) continue;
            q.addKey.run(sign, key);
            changed(listed.push({ sign, key }) - 1);
          }
          n++;
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK'); // the list in memory is wrong after this, but only keys.js calls restore, and it stops here
        throw err;
      }
      return n;
    },
    feedSize(since) {
      return recentFeed(since)?.length ?? pageFrom(since).size;
    },
    feed: (since) => recentFeed(since) ?? buildFeed(since),
    keyBlock: (i) => blockAt(i)?.body,
    // 16 bytes for each block, which change when the block does.
    keyIndex: () => Buffer.concat(Array.from({ length: Math.ceil(listed.length / KEY_BLOCK) }, (_, i) => blockAt(i).tag)),
    // Returns whether the name was added, or else why not.
    logRoster(ex, handle, at) {
      if (q.hasRoster.get(ex, handle)) return 'taken';
      if (q.rosterCount.get(ex).n >= ROSTER_MAX) return 'full';
      q.addRoster.run(ex, handle, at);
      return 'added';
    },
    dropKey(sign) {
      const place = listed.findIndex((r) => r.sign === sign);
      if (place < 0) return false;
      q.dropKey.run(sign);
      changed(place);
      changed(listed.length - 1);
      const last = listed.pop();
      if (last.sign !== sign) listed[place] = last;
      return true;
    },
    dropRoster: (ex, handle) => q.dropRoster.run(ex, handle).changes > 0,
    roster: (ex) => q.roster.all(ex),
  };
}

async function readExactly(req, size) {
  if (Number(req.headers['content-length']) !== size) return null;
  const parts = [];
  let total = 0;
  for await (const part of req) {
    total += part.length;
    if (total > size) return null;
    parts.push(part);
  }
  return total === size ? new Uint8Array(Buffer.concat(parts)) : null;
}

// The lock for a day, as JSON, or null. In review every lock can be asked for by number, approved or not.
export function puzzleFor({ start, puzzles }, time, { review = false, ask = null } = {}) {
  const n = review ? Number(ask ?? 1) : start ? Math.floor((time - Date.parse(start)) / 86400_000) + 1 : 0;
  const puzzle = Object.hasOwn(puzzles, n - 1) && puzzles[n - 1];
  if (!puzzle || !(puzzle.ok || review)) return null;
  return JSON.stringify({ n, clues: puzzle.clues, box: puzzle.box, ...(review && { of: puzzles.length, ok: puzzle.ok }) });
}

// One exercise a week, from the locks' start date. Before there's a start date, only review mode shows one.
export function exerciseFor(exercises, start, time, review = false) {
  const week = start ? Math.floor((time - Date.parse(start)) / (7 * 24 * 60 * MINUTE)) : -1;
  return exercises[review && week < 0 ? 0 : week] ?? null;
}

async function readJson(req, max) {
  const parts = [];
  let total = 0;
  for await (const part of req) {
    if ((total += part.length) > max) return null;
    parts.push(part);
  }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { return null; }
}

// share multiplies every limit, for a station whose visitors all arrive from one address, as they do over Tor or in a classroom.
// pages holds the files that differ from public/ on somebody else's station.
export function createServer(station, { proxies = parseProxies(), hosts = parseHosts(), puzzles = { start: null, puzzles: [] }, exercises = [], powBits = 0, share = 1, review = false, now, names = null, pages = new Map() } = {}) {
  const limit = createLimits(now);
  const hold = createHolds(HOLD_NETWORK, HOLD_STATION, share);
  const take = (who, rules, cost) => limit(who, rules.map((rule) => ({ ...rule, max: rule.max * share })), cost);
  const sending = new WeakMap(); // connection -> replies still going out. One waiting behind another gets no 'close' if the visitor leaves.
  // Saves things that arrive within SIGN_UP_WAIT together. save() takes them all and returns a status for each.
  const together = (save) => {
    let group = null;
    return async (item) => {
      group ??= {
        items: [],
        saved: new Promise((done) => { setTimeout(done, SIGN_UP_WAIT); }).then(() => {
          const { items } = group;
          group = null;
          return save(items);
        }),
      };
      const place = group.items.push(item) - 1;
      return (await group.saved)[place];
    };
  };
  const signUp = together((keys) => station.registerAll(keys));
  const saveDays = together((all) => station.setDays(all));
  // The name table, built at most once a minute unless a claim changes it.
  let table = null, tableAt = 0;
  const nameTable = () => {
    if (table && Date.now() - tableAt < TABLE_AGE) return table;
    tableAt = Date.now();
    return (table = Buffer.from(packTable(names.all().flatMap(({ name, sign }) => {
      const key = station.keyOf(sign);
      return key ? [{ name, key }] : []; // back in when its owner next unlocks
    }))));
  };
  let dayTable = null, dayTableAt = 0, dayTableFor = 0;
  const todaysKeys = () => {
    const today = dayAt(Date.now());
    if (!dayTable || dayTableFor !== today || Date.now() - dayTableAt >= TABLE_AGE) {
      dayTable = Buffer.from(packDayTable(today, station.daysAt(today)));
      dayTableAt = Date.now();
      dayTableFor = today;
    }
    return dayTable;
  };
  // id -> { secret, sign, at }, in memory only and good for one try. Apart, so a flood of one doesn't stop the other.
  const nameChallenges = new Map(), dayChallenges = new Map();
  const answerChallenge = async (challenges, req, who, rules, reply) => {
    const key = await readExactly(req, PUBLIC_KEY_SIZE);
    if (!key) return reply(400);
    if (!take(who, rules)) return reply(429);
    if (!station.listed(key)) return reply(404);
    for (const [id, { at }] of challenges) if (at < Date.now() - CHALLENGE_AGE) challenges.delete(id);
    // Turning people away would let a few networks keep everyone out. Dropping the oldest would let them push out whoever just asked.
    if (challenges.size >= CHALLENGES_MAX) challenges.delete([...challenges.keys()][randomInt(challenges.size)]);
    const { challenge, secret } = makeChallenge(key);
    challenges.set(createHash('sha256').update(challenge).digest('hex'), { secret, sign: callSign(key), at: Date.now() });
    return reply(200, Buffer.from(challenge), 'application/octet-stream');
  };
  const takeChallenge = (challenges, id) => {
    const asked = challenges.get(id);
    challenges.delete(id);
    return asked && asked.at >= Date.now() - CHALLENGE_AGE ? asked : null;
  };
  const answerDays = async (req, who, reply) => {
    const body = await readExactly(req, DAY_POST_SIZE);
    if (!body) return reply(400);
    const { id, proof, first, keys } = readDayPost(body);
    const asked = takeChallenge(dayChallenges, id);
    if (!asked || !timingSafeEqual(proof, daysProof(asked.secret, asked.sign, first, keys))) return reply(403);
    if (Math.abs(first - dayAt(Date.now())) > 1) return reply(400); // midnight can pass on the way here
    return reply(await saveDays({ sign: asked.sign, first, keys }));
  };
  const answerNames = async (req, url, who, reply) => {
    const job = url.pathname.slice('/api/names/'.length);
    if (job === 'challenge') return answerChallenge(nameChallenges, req, who, CLAIM, reply);
    if (!['status', 'order', 'claim'].includes(job)) return reply(404);
    const body = await readJson(req, 1024);
    const isHex = (x) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
    if (!isHex(body?.code)) return reply(400);
    const json = (x) => reply(200, JSON.stringify(x), 'application/json');
    if (job === 'status') return json({ ...names.status(body.code, Date.now()), tokens: names.tokens(Date.now()) });
    const name = cleanName(body.name);
    if (!name) return reply(400);
    if (job === 'order') {
      if (!take(who, ORDER)) return reply(429);
      const why = names.problem(name);
      if (why) return reply(409, why);
      const order = names.order(body.code, Date.now());
      if (order?.state === 'late') return reply(409, 'late');
      return order ? json(order) : reply(503);
    }
    const asked = isHex(body.id) && takeChallenge(nameChallenges, body.id);
    if (!asked || !isHex(body.mac)) return reply(403);
    if (!timingSafeEqual(Buffer.from(body.mac, 'hex'), Buffer.from(claimMac(asked.secret, name, asked.sign, body.code), 'hex'))) return reply(403);
    const why = names.claim(name, asked.sign, codeHash(body.code));
    if (why) return reply(409, why);
    table = null;
    return reply(204);
  };
  let warned = false;
  const server = http.createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
    const reply = (status, body = '', type = 'text/plain', extra = {}) => {
      res.writeHead(status, { ...HEADERS, ...extra, 'Content-Type': type, 'X-Station-Time': String(Date.now()), 'X-Station-Wait': String(station.wait()), 'X-ColdFreq-PoW-Bits': String(powBits) });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    try {
      const forwarded = req.headers['x-forwarded-for'];
      const who = visitorAddress(req.socket.remoteAddress, forwarded, proxies);
      if (forwarded && !warned && who === visitorAddress(req.socket.remoteAddress, '', proxies)) {
        warned = true;
        console.warn('Ignored an X-Forwarded-For header. If it came from your proxy, check that PROXIES lists it and that it sends plain addresses. Until then its visitors share one set of limits.');
      }
      // Another site loading ours in the background would use up the visitor's limits. Links still work.
      if (req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-dest'] !== 'document') return reply(403);
      if (!take(who, [REQUESTS])) return reply(429);
      // body() makes the reply, and only runs once there's room for it.
      const download = (bytes, body, type = 'application/octet-stream', extra = {}) => {
        const release = hold(who, bytes);
        if (release === 'station') return reply(503);
        if (release === 'network') return reply(429);
        const late = setTimeout(() => req.socket.resetAndDestroy(), READ_MAX); // a plain close leaves Linux holding what wasn't read
        const done = () => { if (open.delete(done)) { clearTimeout(late); release(); } };
        const open = sending.get(req.socket).add(done);
        res.once('close', done);
        return take(who, [DOWNLOADS], bytes) ? reply(200, body(), type, extra) : reply(429);
      };
      const host = `http://${req.headers.host}`;
      if (!URL.canParse(host) || !hosts.has(new URL(host).hostname)) return reply(421);
      if (!URL.canParse(req.url, 'http://station')) return reply(400);
      const url = new URL(req.url, 'http://station');
      if (req.method === 'POST') {
        const { origin } = req.headers;
        if (!fromExtension(req.headers) && (!origin || !URL.canParse(origin) || new URL(origin).host !== req.headers.host)) return reply(403);
        if (names && url.pathname.startsWith('/api/names/')) return await answerNames(req, url, who, reply);
        if (url.pathname === '/api/days/challenge') return await answerChallenge(dayChallenges, req, who, DAYS, reply);
        if (url.pathname === '/api/days') return await answerDays(req, who, reply);
        if (url.pathname === '/api/exercise/clear') {
          if (!take(who, EXERCISE)) return reply(429);
          const body = await readJson(req, 512);
          const ex = exerciseFor(exercises, puzzles.start, Date.now(), review);
          const handle = cleanHandle(body?.handle);
          const proof = body?.proof;
          if (!ex || body?.id !== ex.id || !validHandle(handle) || typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof)) return reply(400);
          if (!timingSafeEqual(Buffer.from(proof, 'hex'), Buffer.from(rosterProof(ex.clearKey, handle), 'hex'))) return reply(403);
          const result = station.logRoster(ex.id, handle, Date.now());
          return result === 'added' ? reply(200, JSON.stringify({ ok: true, roster: station.roster(ex.id) }), 'application/json') : reply(409, result);
        }
        const size = { '/api/send': PACKET_SIZE, '/api/keys': PUBLIC_KEY_SIZE }[url.pathname];
        if (!size) return reply(404);
        const body = await readExactly(req, size);
        if (!body) return reply(400);
        if (url.pathname === '/api/keys') {
          // Every visit registers again, so a key we already hold must not use up the limit.
          if (station.listed(body)) return reply(204);
          return reply(take(who, REGISTER) ? await signUp(body) : 429);
        }
        if (powBits && !verifyPow(body, req.headers['x-coldfreq-pow'], powBits)) return reply(428);
        const waiting = station.waiting();
        if (waiting >= QUEUE_MAX) return reply(503); // before counting it against the sender
        const crowded = waiting >= CROWDED;
        if (!take(who, [...SEND, { ...SEND_CROWDED, watch: !crowded }, { ...SEND_PACKED, watch: waiting < PACKED }])) return reply(crowded ? 503 : 429);
        return reply(station.send(body));
      }
      if (req.method !== 'GET' && (req.method !== 'HEAD' || url.pathname.startsWith('/api/'))) return reply(405);
      if (url.pathname === '/api/broadcasts') {
        const since = Number(url.searchParams.get('since') ?? 0);
        if (!Number.isSafeInteger(since) || since < 0) return reply(400);
        return download(station.feedSize(since), () => station.feed(since));
      }
      if (url.pathname === '/api/keys/index') return reply(200, station.keyIndex(), 'application/octet-stream');
      if (url.pathname === '/api/keys') {
        const ask = url.searchParams.get('block') ?? '';
        const block = /^\d{1,3}$/.test(ask) ? station.keyBlock(Number(ask)) : null;
        return block ? download(block.length, () => block) : reply(404);
      }
      if (names && url.pathname === '/api/names') {
        const all = nameTable();
        return url.searchParams.get('have') === all.subarray(0, TAG_SIZE).toString('hex') ? reply(204) : download(all.length, () => all);
      }
      if (url.pathname === '/api/days') {
        const all = todaysKeys();
        return url.searchParams.get('have') === all.subarray(0, TAG_SIZE).toString('hex') ? reply(204) : download(all.length, () => all);
      }
      if (url.pathname === '/api/puzzle') {
        const puzzle = puzzleFor(puzzles, Date.now(), { review, ask: url.searchParams.get('n') });
        return puzzle ? reply(200, puzzle, 'application/json') : reply(204);
      }
      if (url.pathname === '/api/exercise') {
        const ex = exerciseFor(exercises, puzzles.start, Date.now(), review);
        if (!ex) return reply(204);
        const { id, title, brief, stages } = ex;
        return reply(200, JSON.stringify({ id, title, brief, stages, roster: station.roster(id) }), 'application/json');
      }
      if (url.pathname === '/.well-known/security.txt') {
        const until = new Date(Date.now() + 180 * 86_400_000).toISOString();
        return reply(200, `Contact: https://github.com/RunTimeAdmin/coldfreq-station/security/advisories/new\nExpires: ${until}\nPreferred-Languages: en\n`, TYPES.txt);
      }
      const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const type = TYPES[file.split('.').pop()];
      const page = file === '404.html' ? null : pages.get(file);
      if (page) return download(req.method === 'HEAD' ? 0 : page.length, () => page, type);
      if (page === null || !FILES.has(file)) return url.pathname.startsWith('/api/') ? reply(404) : reply(404, pages.get('404.html') ?? NOT_FOUND, TYPES.html);
      const path = new URL(file, PUBLIC);
      if (file === 'token.html' && names) {
        const filled = Buffer.from(withSupply(readFileSync(path, 'utf8'), names.supply()));
        return download(req.method === 'HEAD' ? 0 : filled.length, () => filled, type, kept(file));
      }
      download(req.method === 'HEAD' ? 0 : statSync(path).size, () => readFileSync(path), type, kept(file));
    } catch (err) {
      console.error('request failed:', err.code ?? err.name); // never the address or the body
      if (!res.headersSent) reply(500);
      else res.destroy();
    }
  });
  server.on('connection', (socket) => {
    const open = new Set();
    sending.set(socket, open);
    socket.once('close', () => { for (const done of [...open]) done(); });
  });
  server.setTimeout(60_000); // drops connections that go quiet
  return server;
}

// Lets replies that are on their way finish before stopping, but not for long: Docker gives up on us after ten seconds.
export function closeOnSignal(server, done) {
  const stop = () => {
    server.close(() => { done(); process.exit(0); });
    setTimeout(() => process.exit(0), 5000);
  };
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, stop);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(new URL('./data/', import.meta.url), { recursive: true });
  // Vanity names are off unless NAMES=on. They need a list of words to refuse, or the first bad name is up before anyone sees it.
  const names = process.env.NAMES === 'on' ? createNames(process.env.NAMES_DB || fileURLToPath(new URL('./data/names.db', import.meta.url)), readBlocklist(process.env.NAMES_BLOCKLIST || fileURLToPath(new URL('./data/names-blocked.txt', import.meta.url)))) : null;
  const station = createStation(fileURLToPath(new URL('./data/station.db', import.meta.url)), undefined, undefined, names?.has);
  let wall = Date.now(), steady = performance.now();
  const tick = () => {
    const jump = Math.round((Date.now() - wall - (performance.now() - steady)) / 1000);
    if (Math.abs(jump) > 60) console.error(`The clock jumped ${jump} seconds. A jump back can stop broadcasts for as long as the jump, and a jump forward can erase the stored day. Check that time sync is on.`);
    wall = Date.now();
    steady = performance.now();
    try { station.air(slotAt(Date.now())); } catch (err) { console.error('broadcast failed:', err.message); }
    setTimeout(tick, SLOT_SECONDS * 1000 - (Date.now() % (SLOT_SECONDS * 1000)) + 5);
  };
  tick();
  const port = Number(process.env.PORT ?? 5195);
  // Set PROXIES to the addresses of any proxy in front, such as "127.0.0.1". Limits need the visitor's own address.
  const { PROXIES, HOSTNAMES, LISTEN = '127.0.0.1' } = process.env;
  const whole = (name, usual, max) => {
    const n = Number(process.env[name] || usual);
    if (!Number.isInteger(n) || n < 0 || n > max) throw new Error(`${name} has to be a whole number up to ${max}`);
    return n;
  };
  const powBits = whole('POW_BITS', DEFAULT_POW_BITS, POW_BITS_MAX);
  const share = whole('SHARED_VISITORS', 1, 100) || 1;
  const puzzles = readGames('puzzles.json');
  const { exercises } = readGames('exercises.json');
  const hosts = parseHosts(HOSTNAMES);
  const about = readStation(process.env, [...hosts][LOCAL.length] ?? '');
  if (HOSTNAMES && !isOurs(hosts) && !(about.owner && about.contact)) console.warn("Set STATION_OWNER and STATION_CONTACT, or visitors can't tell who runs this station.");
  // Without a public name this is somebody's own PC, so show every lock for checking.
  const server = createServer(station, { proxies: parseProxies(PROXIES), hosts, puzzles, exercises, powBits, share, names, pages: isOurs(hosts) ? undefined : theirPages(about), review: !HOSTNAMES }).listen(port, LISTEN, () => console.log(`On air at http://localhost:${port}`));
  closeOnSignal(server, () => { station.close(); names?.close(); });
}
