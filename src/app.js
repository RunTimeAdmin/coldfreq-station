import * as c from './crypto.js';
import { DAILY_TEXT_MAX, DAYS_KEPT, DAY_TABLE_MAX, dayAt, lockTo, moveDays, openDaily, packDayPost, packDays, publicDays, readDayTable, readDays, startDays } from './day-keys.js';
import { qrCode } from './qr.js';
import { DEFAULT_POW_BITS, POW_BITS_MAX, powEpochAt, solvePow } from './pow.js';
import { FEED_MAX, readBytes, readFeed } from './feed.js';
import { UNLOCKED, startWatch, stopWatch, watching } from './watch.js';
import { moveFocus } from './focus.js';
import { addPasskey, canUsePasskey, fitsVault, makePasskey, openWithPasskey } from './passkey.js';
import { ICON } from './icon.js';
import { readRecoveryKey, recoveryKey, seedText } from './recovery.js';
import { startPuzzle } from './puzzle-view.js';
import { startExercise } from './exercise-view.js';
import { TWO_PERSON_DAILY_MAX, combineTwoPerson, formatShare, makeTwoPerson, parseTwoPerson } from './twoperson.js';
import { checkProof, cleanCodeWord, codeKey, prove } from './codeword.js';
import { checkSigner, claimedSigner, makeSigner } from './signer.js';
import { newWords, readWords, wordKeys, wordReader } from './words.js';
import { CHALLENGE_SIZE, TABLE_MAX, cleanName, readTable } from './names.js';
import { startNames } from './names-view.js';
import { PASS_MAX, PASS_MIN, closeVault, newLock, openVault } from './vault.js';
import { BACKUP_MAX, makeBackup, openBackup } from './backup.js';
import { INTRO_AT, MESSAGE_OVER, chime, digitTime, onRadioState, playSlot, readWave, readyChime, resumeRadio, setVoice, setVolume, startRadio, stopRadio } from './audio.js';

const $ = (id) => document.getElementById(id);
const STATION = document.documentElement.dataset.station ?? ''; // set in the extension, which isn't served by the station
const KEEP = (24 * 3600) / c.SLOT_SECONDS;
const LOG_ROWS = 10;
const INTRO_EVERY = 10; // slots
const KEY_BLOCK_BYTES = 5e5;
const KEY_BLOCKS_MAX = 160;
const CLOCK_SLACK = 5 * 60_000;
const NAMES_EVERY = 10 * 60_000;
const DAYS_EVERY = 12 * 3600_000;
const DAYS_RETRY = 10 * 60_000;
// Holds the locked vault and the last slot checked. Nothing readable goes in here.
const store = {
  get: (k) => { try { return JSON.parse(localStorage.getItem(`ns-${k}`)); } catch { return null; } },
  set: (k, v) => localStorage.setItem(`ns-${k}`, JSON.stringify(v)),
  drop: (k) => localStorage.removeItem(`ns-${k}`),
};

let clockSkew = 0;     // station time minus ours
let wait = '';         // how long a freq sent now could take, if the station is busy
let powBits = DEFAULT_POW_BITS;
let last = 0;          // newest slot downloaded
let me = null;         // { seed, publicKey, secretKey, sign }
let days = null;       // what our daily keys come from, see day-keys.js
let daysSaved = false; // or a reload would lose the keys we handed out
let listed = false;    // the station has our call sign, and only takes daily keys for one it has
let daysAt = 0;        // when to hand them out next, by performance.now()
let handing = null;    // listing our call sign and handing over daily keys, while that's going on
let needDay = [];      // freqs for us that still have to be opened with a daily key
let lock = null;       // from vault.js, in memory only. A new call sign works without one, but nothing of it is saved until there is one
let pending = null;    // { seed, inbox, erased, contacts } waiting for a passphrase
let justLocked = false; // the page reloaded because of the Lock now button
let found = false;     // the scan opened a message that isn't in the vault yet
let rescan = null;     // slot to look back to after unlocking or restoring
let given = null;      // { keysAt, id }, the keys from five words someone gave us, and the freq they opened
let opened = []; // [{ slot, id, text, words, from, by, nick, sig }]. from is a call sign proven by code word, by is one proven by its key, nick is its name back then, sig is a proof not checked yet, and words means five words opened it
let namesKnown = false; // the station has said which names it has, or that it has none
let names = null;      // the station's vanity names, from readTable(), or null if it has none
let namesAt = 0;       // when to ask for them again, by performance.now()
let contacts = [];     // [{ name, sign, code, key, nick, daily }], where code is a key made from a code word, key is their public key, nick is their vanity name and daily says they've had a daily key, all optional
let erased = []; // [{ slot, id }], kept for good. Anyone who recorded a broadcast can send it again after the station forgets it.
let blocked = []; // [{ sign, name, since }]. What they sent before that slot stays until it's erased.
let erasedIds = new Set(), erasedFrom = erased; // the same ids, for looking up
let onAir = null;      // { slot, groups, mine, silent, raw, count }, where mine means the one read aloud and silent means another in the same slot
let listening = false;
let paused = false;    // we're tuned in, but the device stopped the sound
let soundSlot = 0;
let introDue = false;  // set on tuning in, so the first full broadcast has the intro
let loading = false;
let retryAt = 0;       // by performance.now(), since the computer's clock can jump
let unsure = false;    // last came from our own clock after an unlock, and the station hasn't told us the time yet
let lost = false;
let scanning = '';
const recent = new Map(); // slot -> { groups, mine, silent, raw }
const unseen = new Set(); // ids of messages that came in and aren't on the page yet
const sent = new Set();   // fingerprints of our own packets waiting to air

const WAITS = new Map([['10', 'about 10 minutes'], ['30', 'about half an hour'], ['60', 'an hour or more']]);
const now = () => (Date.now() + clockSkew) / 1000;
const slotNow = () => Math.floor(now() / c.SLOT_SECONDS);
const clockTime = (slot) => new Date(slot * c.SLOT_SECONDS * 1000).toISOString().slice(11, 19);
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (text) => Uint8Array.from(text.match(/../g), (h) => parseInt(h, 16));
const breathe = () => new Promise((r) => setTimeout(r));

async function call(path, options) {
  const began = Date.now();
  const res = await fetch(STATION + path, { ...options, signal: AbortSignal.timeout(15_000) });
  const t = Number(res.headers.get('X-Station-Time'));
  wait = WAITS.get(res.headers.get('X-Station-Wait')) ?? '';
  if (t > 1.7e12 && t < 4e12) clockSkew = t - (began + Date.now()) / 2; // 2023 to 2096. Anything else would break the page's clock.
  const pb = Number(res.headers.get('X-ColdFreq-PoW-Bits'));
  if (Number.isInteger(pb) && pb >= 0 && pb <= POW_BITS_MAX) powBits = pb;
  return res;
}

const vaultData = () => ({ seed: seedText(me.seed), inbox: opened.filter((m) => !m.demo), erased, contacts, ...(blocked.length && { blocked }), ...(days && { days: packDays(days) }) });
const writeVault = (using) => store.set('vault', closeVault(using, vaultData()));

const NO_SPACE = "This browser is out of space, so new messages aren't being saved. Erase some to make room.";
function saveVault() {
  if (!lock) return true; // everything goes in at once when they set a passphrase
  try {
    writeVault(lock);
    if ($('sign-note').textContent === NO_SPACE) note('sign-note', '');
    return true;
  } catch {
    note('sign-note', NO_SPACE);
    return false;
  }
}

// ---- receiving

async function fetchFeed(since) {
  const res = await call(`/api/broadcasts?since=${since}`);
  if (!res.ok) throw new Error('feed');
  return readFeed(await readBytes(res, FEED_MAX));
}

// Hands the station the public halves of our daily keys, so senders can use them. Every unlock does this, so the last browser to unlock
// is the one that gets them, and a page left open does it again before they run out. Never because of a message, like updateNames().
async function publishDays() {
  // If our clock is days off, we'd be handing out the wrong days.
  const first = dayAt(now() * 1000);
  if (!listed || !days || !daysSaved || performance.now() < daysAt || days.day > first || Math.abs(first - dayAt(Date.now())) > 1) return;
  daysAt = performance.now() + DAYS_RETRY;
  const self = me;
  const keys = publicDays(days, first);
  try {
    const asked = await call('/api/days/challenge', { method: 'POST', body: self.publicKey });
    if (!asked.ok) return;
    const challenge = await readBytes(asked, CHALLENGE_SIZE);
    if (me !== self || challenge.length !== CHALLENGE_SIZE) return;
    const res = await call('/api/days', { method: 'POST', body: packDayPost(challenge, self.secretKey, self.sign, first, keys) });
    if (res.ok) daysAt = performance.now() + DAYS_EVERY;
  } catch { /* tried again later */ }
}

// On a timer, never because of a message, or the station would learn that one had come.
async function updateNames() {
  if (performance.now() < namesAt) return;
  namesAt = performance.now() + NAMES_EVERY;
  try {
    const res = await call(`/api/names?have=${names?.tag ?? ''}`);
    if (res.status === 200) names = readTable(await readBytes(res, TABLE_MAX));
    else if (res.status === 404) names = null;
    namesKnown ||= res.ok || res.status === 304 || res.status === 404;
    if (me) pinNames();
    drawNames();
  } catch { /* the old table is still good, and we ask again next time */ }
}

// Multi-worker parallel decryption & PoW pool (falls back to main thread if unavailable).
const POOL_SIZE = typeof navigator !== 'undefined' ? Math.min(4, Math.max(1, navigator.hardwareConcurrency || 2)) : 1;
const workerPool = [];
let workerReqId = 0;
let workerRR = 0;
const workerPending = new Map();
// When one fails or goes quiet, the page does the work itself and tries them again after this pause. A phone that slept looks the same as a stuck worker.
let workersPause = 60_000; // doubled each time, for a browser where they never work
let workersBack = 0;

function spawnWorker(idx) {
  if (typeof Worker === 'undefined') return null;
  try {
    const w = new Worker('/worker.js', { type: 'module' });
    w.onmessage = ({ data }) => {
      const resolve = workerPending.get(data.id);
      if (resolve) { workerPending.delete(data.id); resolve(data.results ?? data.nonce); }
    };
    w.onerror = stopWorkers;
    workerPool[idx] = w;
    if (me?.secretKey) w.postMessage({ type: 'key', secretKey: me.secretKey });
    return w;
  } catch {
    workerPool[idx] = null;
    return null;
  }
}

function ensurePool() {
  if (performance.now() < workersBack || typeof Worker === 'undefined') return [];
  const active = [];
  for (let i = 0; i < POOL_SIZE; i++) {
    const w = workerPool[i] ?? spawnWorker(i);
    if (w) active.push(w);
  }
  return active;
}

// Answers null if the worker fails or takes too long, so a stuck one can't stop the page from receiving.
function askWorker(w, msg, wait) {
  const id = ++workerReqId;
  return new Promise((resolve) => {
    const late = setTimeout(stopWorkers, wait);
    workerPending.set(id, (answer) => { clearTimeout(late); resolve(answer); });
    w.postMessage({ id, ...msg });
  });
}

async function solvePowAsync(packet, bits) {
  if (bits <= 0) return '00000000';
  const epoch = powEpochAt(now() * 1000);
  const pool = ensurePool();
  if (pool.length) {
    const w = pool[workerRR++ % pool.length];
    const res = await askWorker(w, { type: 'pow', packet, bits, epoch }, 60_000);
    if (typeof res === 'string') return res;
  }
  return solvePow(packet, bits, { epoch });
}

function setWorkerKey(secretKey) {
  const pool = secretKey ? ensurePool() : workerPool.filter(Boolean);
  for (const w of pool) w.postMessage(secretKey ? { type: 'key', secretKey } : { type: 'clear' });
}

function stopWorkers() {
  if (performance.now() >= workersBack) { // several often fail together, and that counts once
    workersBack = performance.now() + workersPause;
    workersPause *= 2;
  }
  for (let i = 0; i < workerPool.length; i++) {
    workerPool[i]?.terminate();
    workerPool[i] = null;
  }
  for (const resolve of workerPending.values()) resolve(null);
  workerPending.clear();
}

// Tries our own key, or the one it's given.
async function openPackets(packets, key) {
  if (!key && !me) return packets.map(() => null);
  const pool = ensurePool();
  if (pool.length && packets.length > 0) {
    const workers = Math.min(pool.length, packets.length);
    const chunk = Math.ceil(packets.length / workers);
    const slices = [];
    for (let i = 0; i < workers; i++) {
      const part = packets.slice(i * chunk, (i + 1) * chunk);
      if (part.length) slices.push(askWorker(pool[i], { type: 'open', packets: part, ...(key && { key }) }, 20_000));
    }
    const done = await Promise.all(slices);
    if (done.every(Array.isArray)) return done.flat();
  }
  return packets.map((p) => c.open(key ?? me.secretKey, p));
}

const CANT_OPEN = "A freq came for you that this browser can't open. It was locked to a daily key this browser doesn't have. That happens if you've unlocked this call sign in another browser since, or have just restored it. Ask them to send it again.";
// Returns whether the packet was for us.
function receive(slot, packet, own, byWords) {
  const got = own ?? byWords;
  const id = hex(c.fingerprint(packet));
  if (sent.delete(id)) note('send-note', `Your freq went out at ${clockTime(slot)} UTC.`);
  const mine = Boolean(got);
  // Looked up for every packet, so a long list takes the same time whether or not this one is ours.
  if (erasedFrom !== erased) { erasedFrom = erased; erasedIds = new Set(erased.map((m) => m.id)); }
  if (!own && byWords && given) given.id = id;
  const seen = erasedIds.has(id) || opened.some((m) => m.id === id);
  if (mine && !seen) {
    if (got.daily) own && needDay.push({ slot, id, daily: got.daily }); // the five words have no daily key
    else keep(slot, id, got, !own);
  }
  return mine;
}

function keep(slot, id, { text, body, proof, signer, locked }, words) {
  // Going by our own clock too, or a station that turned its clock back could pass off an old message as new.
  const inDate = slot > Date.now() / 1000 / c.SLOT_SECONDS - KEEP - LOG_ROWS;
  const from = !words && proof && inDate && contacts.find((x) => x.code && checkProof(proof, unhex(x.code), x.sign, me.sign, slot, body))?.sign;
  opened = [{ slot, id, text, ...(words && { words }), ...(locked && { locked }), ...(from && { from }), ...(!words && signer && inDate && { sig: hex(signer) }) }, ...opened].sort((a, b) => b.slot - a.slot);
  found = true;
  unseen.add(id);
}

// Like checkSigners(), this takes a few milliseconds for each, so it waits until the next request has its time.
function openDays() {
  if (!me || !days) return;
  for (const { slot, id, daily } of needDay) {
    if (!opened.some((m) => m.id === id)) keep(slot, id, openDaily(daily, days) ?? { text: CANT_OPEN, locked: true }, false);
  }
  needDay = [];
}

// Checks who signed new messages. It takes a few milliseconds each, so it waits until the next request has its time, or the station could
// tell that a signed one had come. A proof from someone we have no key for is kept for a day, in case their name is newer than our table.
function checkSigners() {
  if (!me || !opened.some((m) => m.sig)) return;
  let changed = false;
  opened = opened.map((m) => {
    if (!m.sig) return m;
    const { sig, ...rest } = m;
    const block = unhex(sig);
    const by = claimedSigner(block);
    const theirKey = knownKey(by);
    if (!theirKey && m.slot > slotNow() - KEEP) return m;
    changed = true;
    if (!theirKey || !checkSigner(block, me.seed, me.publicKey, theirKey, m.slot, new TextEncoder().encode(m.text))) return rest;
    const nick = names?.bySign.get(by)?.name;
    return { ...rest, by, ...(nick && { nick }) };
  });
  if (changed && !found) saveVault();
}

// Call this only once a scan is over, after trying to save what it found. The next unlock tells the station where we got to,
// so stopping short at a message, or saving halfway through, would show which packet was ours.
function saveProgress() {
  if (!lock || rescan !== null || unsure) return;
  if (found) return store.drop('checked'); // look through the whole day again, which doesn't show where the message was
  try { store.set('checked', last); } catch { /* storage is full, so they get checked again */ }
}

function drawWait() {
  const text = wait && `The station is busy. A freq sent now could take ${wait} to air. Some take longer, because they air in random order.`;
  if ($('send-wait').textContent !== text) $('send-wait').textContent = text;
  $('send-wait').hidden = !text;
}

async function update() {
  if (loading || performance.now() < retryAt) return;
  loading = true;
  const asked = updateNames();
  handing = Promise.all([handing, publishDays()]);
  if (me && !names) await asked; // the proofs need the table. Otherwise a slow reply must not hold up the broadcasts.
  let rested = performance.now();
  try {
    if (rescan !== null) { last = rescan; rescan = null; unsure = true; }
    // Our clock was fast until the station told us the time, or its own clock moved back.
    if (last > slotNow() + 1) last = slotNow() - (unsure ? KEEP : LOG_ROWS);
    last = Math.min(last, slotNow());
    for (;;) {
      // Each slot once, in order and not from the future. A bad station could send anything.
      let newest = last;
      const feed = await fetchFeed(last);
      if (last > slotNow() + 1) break; // that reply corrected our clock, so start over from the right place
      unsure = false;
      const batch = feed.filter(({ slot }) => slot > newest && slot <= slotNow() + 1 && (newest = slot));
      const behind = slotNow() - last > 10;
      for (const { slot, packets } of batch) {
        const openedSlot = await openPackets(packets);
        // Goes on after the words have opened something. Stopping would make our next request come sooner, and show which slot it was in.
        const byWords = [];
        for (const key of given ? await given.keysAt(slot) : []) (await openPackets(packets, key)).forEach((got, i) => { byWords[i] ??= got; });
        const mine = packets.map((packet, idx) => receive(slot, packet, openedSlot[idx], byWords[idx]));
        // A day is thousands of tries. Hidden tabs only get a turn once a second, so they work longer each time.
        if (behind && performance.now() - rested > (document.hidden ? 500 : 25)) {
          const minutes = Math.ceil(((slotNow() - slot) * c.SLOT_SECONDS) / 60);
          scanning = `Checking what you missed, ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} to go`;
          await breathe();
          rested = performance.now();
        }
        last = Math.max(last, slot);
        if (slot > slotNow() - LOG_ROWS - 1) recent.set(slot, { groups: c.groups(packets[0]), mine: mine[0], silent: mine.slice(1).some(Boolean), raw: packets[0], count: packets.length });
      }
      if (!batch.length || last >= slotNow() || rescan !== null) break;
    }
    scanning = '';
    lost = false;
    for (const slot of recent.keys()) if (slot < slotNow() - LOG_ROWS) recent.delete(slot);
    const slot = slotNow();
    if (recent.has(slot) && onAir?.slot !== slot) { onAir = { slot, ...recent.get(slot) }; drawDigits(); drawWire(onAir.raw, `SLOT #${slot}`); $('scan-stat').textContent = `${onAir.count} PKTS / SLOT`; sound(); }
    await Promise.allSettled([checkPuzzle(), checkExercise()]); // both done before the drawing and saving below
  } catch {
    lost = true;
  }
  // Each of these requests waits for the last one's reply, so a bad station could hold a reply back and time us with it, see below.
  for (let done; done !== handing;) await (done = handing);
  retryAt = performance.now() + (lost ? 5000 : 1000);
  // Drawing the inbox and saving it take longer when there's a new message. Do them once the requests are done and the next one has its time,
  // or a bad station could send one packet and tell from our next request whether it was ours.
  drawLog();
  drawWait();
  if (!lost) turnDay();
  openDays();
  checkSigners();
  dropBlocked();
  drawInbox();
  if (given && !given.id && !lost && rescan === null) note('given-note', GIVEN_NOT_YET);
  if (found && me) found = !saveVault();
  saveProgress();
  handOver();
  loading = false;
  if (justLocked) $('locked').scrollIntoView({ block: 'center' });
  justLocked = false;
}

// ---- the live broadcast

function drawDigits() {
  $('digits').replaceChildren(...onAir.groups.map((g) => {
    const span = document.createElement('span');
    span.append(...[...g].map((d) => Object.assign(document.createElement('i'), { textContent: d })));
    return span;
  }));
  $('digits').setAttribute('aria-label', `Now reading ${onAir.groups.map((g) => [...g].join(' ')).join(', ')}`);
}

function sound() {
  if (!listening || !onAir || onAir.slot !== slotNow() || soundSlot === onAir.slot) return;
  soundSlot = onAir.slot;
  const elapsed = now() - onAir.slot * c.SLOT_SECONDS;
  // Every five minutes by the clock. Never tie this to whether a packet is real.
  const intro = elapsed < INTRO_AT && (introDue || onAir.slot % INTRO_EVERY === 0);
  if (intro) introDue = false;
  playSlot(onAir.groups, elapsed, intro);
}

// Station status board: slot, phase of the broadcast, countdown, condition and exercise.
const setText = (id, text) => { const el = $(id); if (el && el.textContent !== text) el.textContent = text; };
function drawBoard(slot, at) {
  if (!$('board-slot')) return;
  const dur = c.SLOT_SECONDS;
  setText('board-slot', String(slot).slice(-6));
  const left = Math.max(0, dur - at);
  setText('board-next', `${Math.ceil(left)}s`);
  if ($('board-bar')) $('board-bar').style.transform = `scaleX(${Math.min(1, at / dur)})`;
  const live = onAir?.slot === slot;
  const intro = live && (introDue || slot % INTRO_EVERY === 0);
  let phase = 'STANDBY';
  if (lost) phase = 'NO SIGNAL';
  else if (live) {
    if (at < 0.4) phase = 'CARRIER';
    else if (at < (intro ? INTRO_AT : 2.55)) phase = 'STATION CALL';
    else if (at < digitTime(0)) phase = intro ? 'INTRO' : 'PREAMBLE';
    else if (at < MESSAGE_OVER) {
      const said = [...onAir.groups.join('')].filter((_, i) => at >= digitTime(i)).length;
      phase = `READING ${String(said).padStart(2, '0')}/25`;
    } else phase = 'MESSAGE OVER';
  }
  setText('board-phase', phase);
  const cond = $('cond-badge')?.textContent ?? '';
  setText('board-cond', cond.split('·')[0].trim() || 'COND 5');
  $('board-cond')?.classList.toggle('hot', Boolean($('cond-badge')?.classList.contains('active')));
  const ex = $('exercise');
  let exText = 'NONE ON AIR';
  if (ex && !ex.hidden) {
    const id = ($('ex-title')?.textContent ?? '').split(':')[0].trim() || 'EXERCISE';
    const steps = [...document.querySelectorAll('#ex-steps .ex-step')];
    const cleared = steps.filter((li) => li.classList.contains('cleared')).length;
    exText = steps.length && cleared >= steps.length ? `${id} · CLEARED` : `${id} · ${cleared + 1}/${steps.length || 3}`;
  }
  setText('board-ex', exText);
}

// First-visit path: "Tune in" starts the receiver as well as scrolling to it.
document.querySelector('[data-tune]')?.addEventListener('click', () => {
  if (!listening || paused) $('tune')?.click();
});

let revealed = 0;
function frame() {
  const dur = c.SLOT_SECONDS;
  const slot = slotNow();
  const at = now() - slot * dur;
  $('clock').textContent = `${new Date(now() * 1000).toISOString().slice(11, 19)} UTC`;
  $('progress').style.transform = `scaleX(${at / dur})`;
  if ($('countdown')) $('countdown').textContent = `NEXT TX ${Math.max(0, Math.ceil(dur - at))}s`;
  drawBoard(slot, at);
  if (rescan !== null || (last < slot && at > 0.4) || last > slot + 1) update();
  const live = onAir?.slot === slot;
  if (live) $('digits').querySelectorAll('i').forEach((el, i) => {
    const said = at >= digitTime(i);
    el.className = said ? (at < digitTime(i) + 0.62 ? 'now' : 'said') : '';
  });
  // Hold our own news until the voice has finished, so the reveal lands with the broadcast.
  const over = live && at >= MESSAGE_OVER;
  if (over && revealed !== slot) { revealed = slot; drawLog(); drawInbox(); }
  const yours = over && (onAir.mine || onAir.silent);
  $('state').classList.toggle('yours', yours);
  const text = lost ? 'Lost the station. Trying again.'
    : scanning || (!live ? 'Waiting for the next broadcast' : at < digitTime(0) ? 'Stand by' : !over ? 'Reading' : !yours ? 'End of broadcast' : onAir.mine ? 'That one was for you.' : 'A silent one was for you.');
  setText('state', text);
  setText('given-progress', given && scanning ? `${scanning}.` : '');
  // Screen readers read this one out. The line above changes several times a broadcast, which is too much to listen to.
  setText('alert', lost ? text : scanning ? 'Checking what you missed' : yours ? text : '');
}

const held = (slot) => slot === onAir?.slot && slot === slotNow() && revealed !== slot;

function drawLog() {
  $('log').replaceChildren(...[...recent].sort((a, b) => b[0] - a[0]).filter(([s]) => s !== slotNow() || !held(s)).slice(0, LOG_ROWS).map(([slot, r]) => {
    const li = document.createElement('li');
    const time = Object.assign(document.createElement('time'), { textContent: clockTime(slot) });
    li.append(time, Object.assign(document.createElement('span'), { className: 'mono', textContent: r.groups.join('  ') }));
    if (r.mine || r.silent) li.append(Object.assign(document.createElement('span'), { className: 'yours', textContent: r.mine ? 'For you' : 'A silent one was for you' }));
    return li;
  }));
}

// ---- blocking. It only works on a freq that proves who sent it, since nobody can tell about the rest.

const blockOf = (m) => blocked.find((x) => x.sign === (m.from ?? m.by));
const isBlocked = (m) => m.slot > (blockOf(m)?.since ?? Infinity);

// Only once the requests are done, like the drawing, or the station could tell that one from a blocked sender had come.
function dropBlocked() {
  const gone = opened.filter(isBlocked);
  if (!gone.length) return;
  erased = [...erased, ...gone.map(({ slot, id }) => ({ slot, id }))];
  opened = opened.filter((m) => !gone.includes(m));
  for (const { id } of gone) unseen.delete(id);
  found = true; // so it's saved
}

function setBlocked(next) {
  const before = blocked;
  blocked = next;
  if (!saveVault()) blocked = before;
  drawInbox();
}

function blockButton(m) {
  const sign = m.from ?? m.by;
  const on = blockOf(m);
  const button = Object.assign(document.createElement('button'), { type: 'button', textContent: on ? 'Unblock' : 'Block' });
  button.onclick = () => {
    if (on) return setBlocked(blocked.filter((x) => x.sign !== sign));
    const name = contacts.find((x) => x.sign === sign)?.name ?? m.nick ?? sign;
    if (confirm(`Block ${name}? New freqs that prove they're from this call sign get erased as they arrive, and you can't get those back. The ones you have stay. They can still write to you without proving who they are.`)) setBlocked([...blocked, { sign, name, since: slotNow() }]);
  };
  return button;
}

let blockedDrawn = null;
function drawBlocked() {
  if (blockedDrawn === blocked) return;
  blockedDrawn = blocked;
  $('blocked-box').hidden = !blocked.length;
  $('blocked').replaceChildren(...blocked.map(({ sign, name }) => {
    const li = document.createElement('li');
    const undo = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Unblock' });
    undo.setAttribute('aria-label', `Unblock ${name}`);
    undo.onclick = () => { setBlocked(blocked.filter((x) => x.sign !== sign)); $('settings-title').focus(); };
    li.append(Object.assign(document.createElement('span'), { textContent: name === sign ? sign : `${name}, ${sign}` }), undo);
    return li;
  }));
}

function senderOf({ words, locked, from, by, nick }) {
  if (locked) return 'Not opened';
  if (words) return 'Opened with five words. Anyone who had them could have sent this.';
  // Don't mention a proof that failed. A stranger can add a fake one to sound believable.
  if (!from && !by) return 'Not proven. Anyone could have sent this.';
  if (!from) {
    // The key proves the call sign. The name is what the station's table said, so the call sign is always shown with it.
    if (nick && otherContact(nick, by)) return `Careful: this ${nick} isn't your contact ${otherContact(nick, by).name}. It came from call sign ${by}`;
    const contact = contacts.find((x) => x.sign === by)?.name;
    return `From ${nick ?? contact ?? 'call sign'}${nick && contact && contact.toUpperCase() !== nick ? `, your contact ${contact}` : ''}${nick || contact ? ', ' : ' '}${by}`;
  }
  const name = contacts.find((x) => x.sign === from)?.name;
  return `Proven by code word: ${name ?? `a contact you removed, ${from}`}`;
}

// Freqs from anyone who hasn't proved they're a contact can go in a quiet pile of their own. It's all done here, so the station can't tell.
let onlyKnown = store.get('only-known') === true;
const isKnown = (m) => Boolean(m.words || m.demo || contacts.some((x) => x.sign === (m.from ?? m.by)));
const drawOnlyKnown = () => { $('only-known').textContent = onlyKnown ? 'Show freqs from everyone' : 'Only show people I know'; };
$('only-known').onclick = () => {
  onlyKnown = !onlyKnown;
  try { store.set('only-known', onlyKnown); } catch { /* storage is full or off, so it lasts until the page closes */ }
  for (const id of aside) unseen.delete(id); // they've been on the page, so they aren't news
  drawOnlyKnown();
  drawInbox();
  note('sign-note', !onlyKnown ? 'Freqs from everyone show up together again.'
    : `Freqs from anyone who hasn't proved they're one of your contacts now wait under Unknown senders, with no sound or alert.${awayOn() ? " With this tab closed you'll still get an alert for every freq, because the extension can't tell who sent one." : ''}`);
};
drawOnlyKnown();

const eraseShown = (ids, question) => {
  const seen = new Set(ids); // a new message can be waiting for the voice or for the rest of a catch-up
  if (!confirm(question)) return;
  erased = [...erased, ...opened.filter((m) => !m.demo && seen.has(m.id)).map(({ slot, id }) => ({ slot, id }))];
  opened = opened.filter((m) => !seen.has(m.id));
  for (const id of seen) unlockedDrops.delete(id);
  drawInbox();
  if (me) saveVault();
};
$('erase-all').onclick = () => eraseShown(shown, 'Erase every message here? You can\'t get them back.');
$('erase-unknown').onclick = () => eraseShown(aside, 'Erase every freq from unknown senders? You can\'t get them back.');

const unlockedDrops = new Map(); // message id -> plaintext (in memory only)
let shown = []; // ids of the messages on the page
let aside = []; // and of those under Unknown senders
let inboxDrawn = null; // what the inbox last showed, so an unchanged inbox isn't rebuilt under the user's hands

// Redrawing replaces every element, which would wipe a half-typed key half and drop keyboard focus.
function captureInboxTyping() {
  const saved = [];
  $('inbox-section').querySelectorAll('.tp-box[data-drop]').forEach((box) => {
    const input = box.querySelector('input');
    const err = box.querySelector('.tp-err');
    saved.push({
      drop: box.dataset.drop,
      value: input?.value ?? '',
      focused: input === document.activeElement,
      start: input?.selectionStart ?? null,
      end: input?.selectionEnd ?? null,
      err: err && !err.hidden ? err.textContent : null,
    });
  });
  return saved;
}

function restoreInboxTyping(saved) {
  for (const s of saved) {
    const box = [...$('inbox-section').querySelectorAll('.tp-box[data-drop]')].find((b) => b.dataset.drop === s.drop);
    if (!box) continue;
    const input = box.querySelector('input');
    if (input && s.value) input.value = s.value;
    if (input && s.focused) {
      input.focus({ preventScroll: true });
      if (s.start !== null) try { input.setSelectionRange(s.start, s.end); } catch { /* not selectable */ }
    }
    const err = box.querySelector('.tp-err');
    if (err && s.err) { err.hidden = false; err.textContent = s.err; }
  }
}

// ---- alerts, for when the page is open but out of sight

const canAlert = typeof Notification !== 'undefined';
const alertsOn = () => canAlert && store.get('alerts') === true && Notification.permission === 'granted';
const drawAlerts = () => { $('alerts').hidden = !canAlert; $('alerts').textContent = alertsOn() ? 'Turn off alerts' : 'Alert me to freqs'; drawAway(); };

// The extension can keep checking after its page closes. That means leaving the key in the browser's memory, so it's off unless asked for.
const canWatch = Boolean(STATION && globalThis.chrome?.storage?.session);
const awayOn = () => canWatch && alertsOn() && store.get('away') === true;
const drawAway = () => { $('away').hidden = !canWatch || !lock || !alertsOn(); $('away').textContent = awayOn() ? 'Stop alerts when the tab closes' : 'Keep alerts on with the tab closed'; };
let handed = 0; // where the background check would start from
function handOver() {
  if (!awayOn() || !lock || rescan !== null || unsure || !last || handed === last) return;
  handed = last;
  startWatch(me.secretKey, last).catch(() => { handed = 0; });
}

$('away').onclick = async () => {
  if (awayOn()) {
    store.drop('away');
    await stopWatch();
    drawAway();
    return note('sign-note', 'Alerts now stop when you close this tab.');
  }
  store.set('away', true);
  handed = 0;
  handOver();
  drawAway();
  note('sign-note', "You'll get alerts with this tab closed, as long as your browser is running. Your key stays in the browser's memory until you press Lock now or quit the browser. After that, alerts wait until you unlock ColdFreq again.");
};
$('away-stop').onclick = async () => { await stopWatch(); $('away-locked').hidden = true; };

// Never give this an icon, image or sound. The browser would fetch it as a message opens, which tells the station which broadcast was ours.
function showAlert(body) {
  const alert = new Notification('ColdFreq', { body, tag: 'coldfreq' });
  alert.onclick = () => { window.focus(); alert.close(); };
}

// Says that something came, and nothing about what or who. It can show on a locked screen.
function alertAway() {
  if (!alertsOn() || (!document.hidden && document.hasFocus())) return;
  try { showAlert("You've got a freq. Open the ColdFreq tab to read it."); } catch { /* the browser changed its mind, and the message is on the page anyway */ }
}

// Chrome asks for the page's icon again when the page first makes a sound. If that sound is the one for a freq, the station would see
// the request and know which broadcast was ours. So the icon is kept in the page. The extension has its own copy and asks nobody.
if (!STATION) document.querySelector('link[rel="icon"]')?.setAttribute('href', `data:image/svg+xml,${encodeURIComponent(ICON)}`);

// The sound for a freq, on unless it's been muted.
let chimes = store.get('chime') !== false;
const drawChime = () => { $('chime').textContent = chimes ? 'Mute the freq sound' : 'Turn on the freq sound'; };
$('chime').hidden = typeof AudioContext === 'undefined';
$('chime').onclick = () => {
  chimes = !chimes;
  try { store.set('chime', chimes); } catch { /* storage is full or off, so it lasts until the page closes */ }
  if (chimes) {
    readyChime();
    chime().catch(() => {});
  }
  drawChime();
  note('sign-note', chimes ? "That's the sound you'll hear when a freq opens here." : 'The freq sound is off.');
};
drawChime();
document.addEventListener('click', readyChime, { once: true });

$('alerts').onclick = async () => {
  if (alertsOn()) {
    store.drop('alerts');
    store.drop('away');
    if (canWatch) await stopWatch();
    drawAlerts();
    return note('sign-note', 'Alerts are off.');
  }
  const answer = await Notification.requestPermission();
  if (answer !== 'granted') return note('sign-note', answer === 'denied' ? "Your browser is blocking alerts from this page. Allow notifications for it in the browser's settings, then try again." : 'Alerts are still off.');
  try {
    showAlert('Alerts are on. This is what one looks like.'); // phones allow alerts, then refuse to show one
    store.set('alerts', true);
  } catch {
    return note('sign-note', "This browser can't show alerts from a page.");
  }
  drawAlerts();
  note('sign-note', 'Alerts are on. They only work while this tab is open and unlocked, and never show the message or who sent it.');
};

function drawInbox() {
  const active = document.activeElement; // read before anything is hidden, which would lose it
  drawBlocked();
  const show = opened.filter((m) => !held(m.slot) && !isBlocked(m));
  const quiet = onlyKnown ? show.filter((m) => !isKnown(m)) : [];
  const loud = show.filter((m) => !quiet.includes(m));
  shown = loud.map((m) => m.id);
  aside = quiet.map((m) => m.id);
  for (const m of quiet) if (!m.sig) unseen.delete(m.id); // one whose signature isn't checked yet may still turn out to be a contact
  drawGiven();
  if (shown.filter((id) => unseen.delete(id)).length) {
    alertAway();
    if (chimes) chime().catch(() => {});
  }
  $('erase-all').hidden = loud.length < 2;
  $('unknown').hidden = !quiet.length;
  $('unknown-title').textContent = `Unknown senders (${quiet.length})`;
  $('erase-unknown').hidden = quiet.length < 2;
  $('inbox-section').hidden = !show.length;
  const signature = JSON.stringify([loud, quiet].map((list) => list.map((m) => [m.id, senderOf(m), Boolean(blockOf(m))])).concat([[...unlockedDrops.keys()]]));
  if (signature === inboxDrawn) return;
  inboxDrawn = signature;
  const typing = captureInboxTyping();
  const controls = (li) => [...li.querySelectorAll('button, input')];
  const lists = [$('inbox'), $('unknown-list')];
  const list = lists.find((ul) => [...ul.children].some((li) => li.contains(active)));
  const row = list ? [...list.children].findIndex((li) => li.contains(active)) : -1;
  const at = list && { row, id: list.children[row].dataset.id };
  const parsedByDrop = new Map();
  for (const m of show) {
    const env = parseTwoPerson(m.text);
    if (env) {
      const list = parsedByDrop.get(env.dropId) ?? [];
      list.push(env);
      parsedByDrop.set(env.dropId, list);
    }
  }
  const draw = (m) => {
    const li = document.createElement('li');
    li.dataset.id = m.id;
    li.tabIndex = -1;
    const when = new Date(m.slot * c.SLOT_SECONDS * 1000);
    const erase = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Erase' });
    erase.onclick = () => {
      opened = opened.filter((x) => x.id !== m.id);
      unlockedDrops.delete(m.id);
      if (!m.demo) erased = [...erased, { slot: m.slot, id: m.id }];
      drawInbox();
      if (me && !m.demo) saveVault();
    };
    const env = parseTwoPerson(m.text);
    let bodyEl;
    if (env && !unlockedDrops.has(m.id)) {
      const box = Object.assign(document.createElement('div'), { className: 'tp-box' });
      box.dataset.drop = m.id;
      const head = Object.assign(document.createElement('div'), { className: 'tp-head mono' });
      head.append(
        Object.assign(document.createElement('span'), { textContent: `SEALED TWO-PERSON DROP #${env.dropId} · HALF ${env.role}` }),
        Object.assign(document.createElement('span'), { textContent: '2-OF-2 REQUIRED' }),
      );
      const copyHalf = Object.assign(document.createElement('button'), { type: 'button', textContent: `Copy Half ${env.role}` });
      const err = Object.assign(document.createElement('p'), { className: 'tp-err', hidden: true });
      copyHalf.onclick = async () => {
        try {
          await navigator.clipboard.writeText(formatShare(env.dropId, env.shareHex));
          copyHalf.textContent = `Half ${env.role} copied`;
        } catch {
          err.hidden = false;
          err.textContent = `Copy manually: ${formatShare(env.dropId, env.shareHex)}`;
        }
      };
      const inp = Object.assign(document.createElement('input'), {
        className: 'mono',
        placeholder: `Paste Officer ${env.role === 'A' ? 'B' : 'A'}'s key half`,
        autocomplete: 'off',
        spellcheck: false,
      });
      inp.setAttribute('aria-label', `Officer ${env.role === 'A' ? 'B' : 'A'}'s key half for drop ${env.dropId}`);
      const openBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Combine & open' });
      openBtn.onclick = () => {
        const plain = combineTwoPerson(env, inp.value);
        if (!plain) {
          err.hidden = false;
          err.textContent = 'Key half did not match this drop.';
          return;
        }
        unlockedDrops.set(m.id, plain);
        drawInbox();
      };
      const row = Object.assign(document.createElement('div'), { className: 'row' });
      row.append(copyHalf, openBtn);
      const partner = (parsedByDrop.get(env.dropId) ?? []).find((x) => x.role !== env.role && x.cipherHex === env.cipherHex);
      if (partner) {
        const autoBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Auto-combine (both halves here)' });
        autoBtn.onclick = () => {
          const plain = combineTwoPerson(env, partner.shareHex);
          if (plain) { unlockedDrops.set(m.id, plain); drawInbox(); }
        };
        row.append(autoBtn);
      }
      box.append(head, inp, row, err);
      bodyEl = box;
    } else if (env && unlockedDrops.has(m.id)) {
      bodyEl = Object.assign(document.createElement('p'), {
        className: 'words',
        textContent: `[TWO-PERSON DROP #${env.dropId} UNLOCKED]\n${unlockedDrops.get(m.id)}`,
      });
    } else {
      bodyEl = Object.assign(document.createElement('p'), { className: 'words', textContent: m.text });
    }
    const actions = Object.assign(document.createElement('div'), { className: 'actions' });
    actions.append(erase, ...(me && (m.from ?? m.by ?? me.sign) !== me.sign ? [blockButton(m)] : []));
    const answer = m.words && ANSWER.exec(m.text)?.[1];
    li.append(
      // Above the words, which get their own box so they can't pass for another entry.
      Object.assign(document.createElement('p'), { className: m.from || (m.by && !(m.nick && otherContact(m.nick, m.by))) ? 'from proven' : 'from', textContent: senderOf(m) }),
      bodyEl,
      ...(answer ? [answerButton(answer)] : []),
      actions,
      Object.assign(document.createElement('time'), { dateTime: when.toISOString(), textContent: `Aired ${when.toLocaleString()}` }),
    );
    return li;
  };
  $('inbox').replaceChildren(...loud.map(draw));
  $('unknown-list').replaceChildren(...quiet.map(draw));
  if (at) {
    // Back to the same button. Otherwise to the message itself, never its Erase button: holding Enter would erase one after another.
    const rows = [...list.children];
    const same = lists.flatMap((ul) => [...ul.children]).find((li) => li.dataset.id === at.id);
    const next = same ?? rows[Math.min(at.row, rows.length - 1)];
    const target = (same && controls(same).find((x) => x.textContent === active.textContent)) ?? next;
    (target ?? $('sign-title')).focus({ preventScroll: Boolean(target) });
  } else if ([$('erase-all'), $('erase-unknown')].some((x) => x === active && x.hidden)) $('sign-title').focus({ preventScroll: true });
  restoreInboxTyping(typing);
}

// ---- a freq opened with five words, for someone who may not have a call sign yet

const answerLine = (sign) => `\n\nAnswer me at ${sign}`;
const ANSWER = /\n\nAnswer me at ((?:[0-9A-Z]{4}-){4}[0-9A-Z]{4})$/;

function answerButton(sign) {
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'answer', textContent: 'Answer' });
  button.onclick = () => {
    $('by-words').checked = false;
    drawByWords();
    setTo(sign);
    $('text').focus();
    note('send-note', me ? '' : "You don't have a call sign yet, so they can't write back unless you make one and put it in your message.");
  };
  return button;
}

function drawGiven() {
  if (!given?.id || !shown.includes(given.id)) return;
  $('given-next').hidden = Boolean(me);
  if ($('given-note').textContent !== GIVEN_OPEN) note('given-note', GIVEN_OPEN);
}
const GIVEN_OPEN = "It's open, under Decoded for you.";
const GIVEN_NOT_YET = "Nothing yet. If it hasn't aired, it opens here when it does, so leave this page open. If nothing comes, check the words and their order with whoever gave them to you.";

$('given-open').onclick = () => {
  $('given-box').open = true;
  $('given-box').scrollIntoView({ block: 'center' });
  $('given-words').focus({ preventScroll: true });
};
$('given-words').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('given').requestSubmit(); } };
$('given').onsubmit = async (e) => {
  e.preventDefault();
  const { words, problem } = readWords($('given-words').value);
  if (problem) return note('given-note', problem);
  $('given-button').disabled = true;
  note('given-note', 'Making the key from your words');
  try {
    const keysAt = wordReader(words);
    for (const slot of [slotNow() - KEEP, slotNow()]) await keysAt(slot); // now, so running out of memory is noticed here
    given = { keysAt, id: null };
  } catch {
    return note('given-note', 'This browser ran out of memory. Close some tabs and try again.');
  } finally {
    $('given-button').disabled = false;
  }
  $('given-next').hidden = true;
  rescan = Math.min(rescan ?? Infinity, slotNow() - KEEP);
  note('given-note', 'Looking through the last 24 hours. This can take a few minutes.');
};

// Messages the words opened before this browser had a call sign, or while it was locked, are saved with the rest.
const withGiven = (inbox) => [...opened.filter((m) => m.words && !inbox.some((x) => x.id === m.id)), ...inbox].sort((a, b) => b.slot - a.slot);

// ---- call sign

const note = (id, text) => { $(id).textContent = text; };
const show = (id) => { for (const p of ['busy', 'insecure', 'no-sign', 'choose', 'locked', 'has-sign']) $(p).hidden = p !== id; $('sign-box').hidden = id !== 'has-sign'; };

// Deletes the daily keys that are too old. Only once the station has told us the time, and both clocks have to agree that a day is over.
// Otherwise a wrong clock, or a station that sets its own ahead, would delete keys we still need.
function turnDay() {
  if (!me) return;
  const today = dayAt(Math.min(Date.now(), now() * 1000));
  const next = moveDays(days ?? startDays(today - DAYS_KEPT), today);
  if (next === days && daysSaved) return;
  days = next;
  daysSaved = saveVault() && Boolean(lock);
}

function useSeed(seed, saved) {
  const keys = c.keysFromSeed(seed);
  me = { seed, ...keys, sign: c.callSign(keys.publicKey) };
  setWorkerKey(me.secretKey);
  days = readDays(saved);
  daysSaved = Boolean(days);
  daysAt = 0;
  listed = false;
  handed = 0;
  navigator.locks?.request(UNLOCKED, () => new Promise(() => {})); // the background check leaves alerts to us while we hold this
  show('has-sign');
  $('self').hidden = false;
  if ($('self2')) $('self2').hidden = false;
  drawContacts();
  $('sign').textContent = me.sign;
  drawKept();
}

// Until there's a passphrase, the page asks for one and leaves out what only makes sense for a saved call sign.
function drawKept() {
  $('choose').hidden = Boolean(lock);
  $('keep-why').hidden = false;
  for (const id of ['lock-now', 'save-backup', 'change-pass']) $(id).hidden = !lock;
  drawNames();
  drawAlerts();
  drawPasskey();
}
window.addEventListener('beforeunload', (e) => { if (me && !lock) { e.preventDefault(); e.returnValue = true; } }); // Chrome before 119 only knows the second

// Each unlock does this again, which puts us back if a full list dropped us.
function register() {
  const done = listUs();
  // Now, for someone who only looks in for a moment. A new call sign has no daily keys until the first broadcasts are in.
  handing = Promise.all([handing, done.then(publishDays)]);
  return done;
}

async function listUs() {
  const self = me;
  try {
    const { status } = await call('/api/keys', { method: 'POST', body: self.publicKey });
    if (status === 204 && me === self) listed = true;
    if (status === 429) {
      note('sign-note', "Too many call signs were made from your network, so yours isn't on the station's list, and most people can't write to you yet. " + (lock ? 'Your call sign is saved. Open this page again in an hour or two.' : 'Set a passphrase to keep it, then open this page again in an hour or two.'));
      return false;
    }
    if (status !== 204) throw new Error();
    note('sign-note', '');
    return true;
  } catch {
    note('sign-note', "The station hasn't listed your call sign, so most people can't write to you yet. " + (lock ? 'Reload to try again.' : 'Setting a passphrase tries again.'));
    return false;
  }
}

function choosePassphrase(next) {
  pending = next;
  $('keep-why').hidden = true;
  note('sign-note', '');
  show('choose');
  $('pass').focus();
}

$('make').onclick = async () => {
  store.drop('checked');
  opened = withGiven([]);
  erased = [];
  $('given-next').hidden = true;
  useSeed(c.newSeed());
  moveFocus($('sign-title'), $('no-sign'));
  drawInbox();
  if (await register()) note('sign-note', "Call sign ready. Click 'Use mine' in Transmit to send yourself a live test broadcast.");
};

function showPass(on) {
  $('pass').type = on ? 'text' : 'password';
  $('pass-show').textContent = on ? 'Hide' : 'Show';
  $('pass-show').setAttribute('aria-pressed', String(on));
}
$('pass-show').onclick = () => showPass($('pass').type !== 'text');

for (const id of ['pass', 'unlock-pass', 'backup-pass', 'old-pass', 'new-pass', 'new-pass-again', 'code']) $(id).maxLength = PASS_MAX;

function passProblem(pass, again) {
  if ([...pass].length < PASS_MIN) return `Use at least ${PASS_MIN} characters. Four random words work well.`;
  return pass === again ? '' : "Those two don't match. Type them again.";
}

$('choose').onsubmit = async (e) => {
  e.preventDefault();
  const pass = $('pass').value;
  const problem = passProblem(pass, pass);
  if (problem) return note('sign-note', problem);
  showPass(false);
  if (me) return keepSign(pass);
  if (store.get('vault') && !confirm(REPLACES)) return;
  $('given-next').hidden = true;
  $('choose-button').disabled = true;
  note('sign-note', 'Locking your key');
  try {
    const fresh = await newLock(pass);
    pending.inbox = withGiven(pending.inbox);
    const data = { seed: seedText(pending.seed), inbox: pending.inbox, erased: pending.erased, contacts: [] };
    store.drop('checked'); // so a scan cut short by a reload starts over
    store.set('vault', closeVault(fresh, data));
    if (!passkeyOn()) store.drop('passkey');
    lock = fresh;
  } catch {
    return note('sign-note', "This browser couldn't save your key, so nothing was changed. Free up some space or memory and try again.");
  } finally {
    $('choose-button').disabled = false;
  }
  for (const old of ['seed', 'inbox', 'erased']) store.drop(old); // unprotected copies from the first version
  $('choose').reset();
  ({ inbox: opened, erased } = pending);
  contacts = [];
  blocked = [];
  const { seed, done, from } = pending;
  pending = null;
  useSeed(seed);
  moveFocus($('sign-title'), $('choose'));
  rescan = from ?? null;
  drawInbox();
  if (await register()) note('sign-note', done);
};

const KEEP_KEY = 'Next, press Show recovery key and keep a copy, in case you forget the passphrase.';
// Saves the call sign they've been using, with whatever came in meanwhile.
async function keepSign(pass) {
  $('choose-button').disabled = true;
  note('sign-note', 'Locking your key');
  try {
    const fresh = await newLock(pass);
    if (!me) return; // deleted while we were working
    writeVault(fresh);
    lock = fresh;
  } catch {
    return note('sign-note', "This browser couldn't save your call sign, so it's still gone if this tab closes. Free up some space or memory and try again.");
  } finally {
    $('choose-button').disabled = false;
  }
  $('choose').reset();
  moveFocus($('sign-title'), $('choose'));
  drawKept();
  $('settings').open = true; // the note asks for the recovery key
  await handing; // so a slow first listing can't write its note over ours
  if (listed || await register()) note('sign-note', `Your call sign is saved. ${KEEP_KEY}`);
}

$('unlock').onsubmit = (e) => {
  e.preventDefault();
  return unlock(() => openVault($('unlock-pass').value, store.get('vault')), "That passphrase didn't work. Try again.");
};
const PASSKEY_FAILED = "That didn't unlock it. Try again, or type your passphrase.";
$('unlock-passkey').onclick = () => unlock((signal) => openWithPasskey(store.get('passkey'), store.get('vault'), signal).catch(() => null), PASSKEY_FAILED, true);

let unlocking = null; // the newest try. A passphrase takes over from a device prompt that's still open, or one that hangs would lock them out.
async function unlock(open, failed, byDevice = false) {
  unlocking?.abort();
  const mine = unlocking = new AbortController();
  $('unlock-button').disabled = !byDevice;
  $('unlock-passkey').disabled = true;
  note('sign-note', 'Unlocking');
  let read = false;
  try {
    const found = await open(mine.signal);
    if (mine !== unlocking) return;
    if (burned || me) return note('sign-note', ''); // deleted or restored another way while we were working
    if (!found) return note('sign-note', failed);
    read = true;
    const { seed } = readRecoveryKey(found.data.seed);
    $('unlock').reset();
    lock = found.lock;
    ({ erased, contacts = [], blocked = [] } = found.data); // older vaults have no contacts or blocks
    opened = withGiven(found.data.inbox);
    useSeed(seed, found.data.days);
    moveFocus($('sign-title'), $('unlock'));
    keepKeys(invited);
    pinNames();
    rescan = Math.max(slotNow() - KEEP, Math.min(store.get('checked') ?? 0, slotNow() - LOG_ROWS));
    drawInbox();
  } catch {
    return note('sign-note', read ? "It unlocked, but something in your saved call sign couldn't be read. Reload and try again. If that doesn't help, open \"I forgot it\" and use your recovery key or backup file." : 'This browser ran out of memory. Close some tabs and try again.');
  } finally {
    if (mine === unlocking) $('unlock-button').disabled = $('unlock-passkey').disabled = false;
  }
  await register();
}

// ---- Face ID or a fingerprint in place of the passphrase, only on the website

const DELETE_ENTRY = "Delete the ColdFreq entry from your device's passwords too, or it can still open an older copy of this browser's data.";
let canPasskey = false;
let newPasskey = null; // made, but not proven to work yet
let checks = 0;        // how often proving it has failed
const passkeyOn = () => fitsVault(store.get('passkey'), store.get('vault'));
if (!STATION) canUsePasskey().then((can) => { canPasskey = can; drawPasskey(); });

function drawPasskey() {
  const on = passkeyOn();
  $('unlock-passkey').hidden = !on;
  $('passkey').hidden = !lock || !(on || canPasskey);
  $('passkey').textContent = on ? 'Turn off Face ID and fingerprint' : 'Use Face ID or fingerprint';
  if (on || !lock) $('passkey-box').hidden = true;
  $('passkey').setAttribute('aria-expanded', String(!$('passkey-box').hidden));
  $('passkey-button').textContent = newPasskey ? 'Check it and finish' : 'Turn it on';
}

$('passkey').onclick = () => {
  if (passkeyOn()) {
    store.drop('passkey');
    note('sign-note', `Face ID and fingerprint are off here. ${DELETE_ENTRY}`);
  } else $('passkey-box').hidden = !$('passkey-box').hidden;
  drawPasskey();
};

$('passkey-button').onclick = async () => {
  const using = lock;
  $('passkey-button').disabled = true;
  note('sign-note', 'Follow what your device asks. It asks twice, to check that it works.');
  try {
    newPasskey ??= await makePasskey();
    const saved = newPasskey && await addPasskey(newPasskey, using);
    if (lock !== using) return; // locked, deleted or a new passphrase while the device was asking
    if (!saved) {
      newPasskey = null;
      return note('sign-note', "This device or browser can't unlock ColdFreq that way yet. Nothing was changed, and your passphrase works as before. You can delete the ColdFreq entry from your device's passwords.");
    }
    try { store.set('passkey', saved); } catch { return note('sign-note', "This browser is out of space, so that couldn't be saved. Free up some space and try again."); }
    newPasskey = null;
    moveFocus($('passkey'), $('passkey-box'));
    note('sign-note', 'Done. Next time, unlock with Face ID or your fingerprint. Keep your passphrase and your recovery key. If the ColdFreq entry on this device goes away, they are the only way back in.');
  } catch {
    // Some browsers want a fresh press for the second question.
    if (newPasskey && ++checks > 2) newPasskey = null; // deleted from the device, or it never will work
    if (!newPasskey) checks = 0;
    note('sign-note', newPasskey ? 'Almost there. Press Check it and finish.' : "That didn't turn on. Nothing was changed.");
  } finally {
    $('passkey-button').disabled = false;
    drawPasskey();
  }
};

$('forgot').onclick = () => { show('no-sign'); $('make').hidden = true; $('have-key').open = true; $('seed').focus(); };

$('restore').onsubmit = (e) => {
  e.preventDefault();
  const typed = readRecoveryKey($('seed').value);
  if (!typed) {
    note('sign-note', "That recovery key has a typo, or part of it is missing. Check it and try again.");
    return $('sign-note').scrollIntoView({ block: 'nearest' }); // the backup file form is in between
  }
  const { seed, checked } = typed;
  $('seed').value = '';
  // Look through everything the station still has.
  choosePassphrase({ seed, inbox: [], erased: [], from: slotNow() - KEEP, done: 'Welcome back.' });
  // An older key has nothing to check it by, so a typo quietly gives a different call sign.
  note('sign-note', `This key is for ${c.callSign(c.keysFromSeed(seed).publicKey)}.${checked ? '' : " If that isn't your call sign, reload and check the key for typos."}`);
};

const REPLACES = 'This replaces the locked call sign in this browser, along with its contacts and saved messages. Continue?';
$('restore-file').onsubmit = async (e) => {
  e.preventDefault();
  const file = $('backup-file').files[0];
  if (!file) return note('sign-note', 'Choose your backup file first.');
  $('restore-file-button').disabled = true;
  note('sign-note', 'Opening your backup');
  let got;
  try {
    got = file.size > BACKUP_MAX ? 'not a backup' : await openBackup($('backup-pass').value, await file.text());
    if (burned || me) return; // deleted or made another way while we were working
    if (got === 'not a backup') return note('sign-note', "That isn't a ColdFreq backup file.");
    if (!got) return note('sign-note', "That passphrase didn't open the file. Use the one you had when you saved it. If you're sure it's right, the file is damaged.");
    if (store.get('vault') && !confirm(REPLACES)) return note('sign-note', '');
    store.drop('checked'); // so a scan cut short by a reload starts over
    store.set('vault', closeVault(got.lock, got.data));
    if (!passkeyOn()) store.drop('passkey');
    lock = got.lock;
    ({ erased, contacts, blocked = [] } = got.data);
    opened = withGiven(got.data.inbox);
  } catch {
    return note('sign-note', "This browser couldn't open or save your backup, so nothing was changed. Free up some space or memory and try again.");
  } finally {
    $('restore-file-button').disabled = false;
  }
  for (const old of ['seed', 'inbox', 'erased']) store.drop(old); // unprotected copies from the first version
  $('restore-file').reset();
  pending = null;
  useSeed(readRecoveryKey(got.data.seed).seed);
  moveFocus($('sign-title'), $('restore-file'));
  keepKeys(invited);
  pinNames();
  rescan = slotNow() - KEEP; // look through everything the station still has
  drawInbox();
  if (await register()) note('sign-note', 'Welcome back. Your contacts and saved messages came with you.');
};

async function copy(text, done) {
  try { await navigator.clipboard.writeText(text); note('sign-note', done); }
  catch { note('sign-note', `Couldn't copy. Select this and copy it by hand: ${text}`); }
}
// The extension leaves the token out.
if ($('token-copy')) $('token-copy').onclick = async () => {
  try { await navigator.clipboard.writeText($('token-address').textContent); note('token-note', 'Token address copied.'); }
  catch { note('token-note', "Couldn't copy. Select the address and copy it by hand."); }
};
$('copy').onclick = () => copy(me.sign, 'Call sign copied.');
$('invite').onclick = () => copy(c.inviteLink(STATION || location.origin, me.sign, me.publicKey), "Invite link copied. Whoever opens it gets this page with your call sign filled in. It's long because it holds your public key, so it works even if the station's list drops you.");
// Uses their name if they have one. A name comes with its key, so that link works even if the station's list drops them.
const shortLink = () => c.inviteLink(STATION || location.origin, myName() ?? me.sign);
$('invite-short').onclick = () => copy(shortLink(), myName() ? `Link copied. Anyone who opens it can send a freq to ${myName()}, with no call sign of their own.` : "Short link copied. It only works while your call sign is on the station's list.");

function drawQr() {
  if (!me) $('qr-box').hidden = true;
  $('qr').setAttribute('aria-expanded', String(!$('qr-box').hidden));
  $('qr').textContent = $('qr-box').hidden ? 'Show QR code' : 'Hide QR code';
  if ($('qr-box').hidden || $('qr-link').textContent === shortLink()) return;
  const link = shortLink(), code = qrCode(link);
  $('qr-link').textContent = link;
  $('qr-code').hidden = !code; // a station with a very long address
  const pen = code && $('qr-code').getContext('2d');
  if (!pen) return;
  const cell = 8, edge = 4;
  $('qr-code').width = $('qr-code').height = (code.length + edge * 2) * cell;
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, $('qr-code').width, $('qr-code').height);
  pen.fillStyle = '#000';
  code.forEach((row, y) => row.forEach((on, x) => { if (on) pen.fillRect((x + edge) * cell, (y + edge) * cell, cell, cell); }));
}
$('qr').onclick = () => { $('qr-box').hidden = !$('qr-box').hidden; drawQr(); };

$('backup').onclick = () => {
  const reveal = $('backup-box').hidden;
  $('backup-box').hidden = !reveal;
  $('backup-key').textContent = reveal ? recoveryKey(me.seed) : '';
  $('backup').textContent = reveal ? 'Hide recovery key' : 'Show recovery key';
  $('backup').setAttribute('aria-expanded', String(reveal));
};

$('settings').ontoggle = () => { if (!$('settings').open && !$('backup-box').hidden) $('backup').onclick(); }; // closed means the key is put away

$('save-backup').onclick = () => {
  const url = URL.createObjectURL(new Blob([makeBackup(lock, vaultData())], { type: 'application/json' }));
  Object.assign(document.createElement('a'), { href: url, download: `coldfreq-backup-${new Date().toISOString().slice(0, 10)}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  note('sign-note', "Backup file saved to your downloads. It opens with the passphrase you use now, even if you change it later. Save a new one when you add contacts.");
};

document.addEventListener('visibilitychange', () => {
  if (document.hidden && !$('backup-box').hidden) $('backup').click();
});

function showChange(open) {
  $('change').hidden = !open;
  $('change').reset();
  $('change-pass').setAttribute('aria-expanded', String(open));
  if (open) $('old-pass').focus();
}
$('change-pass').onclick = () => { note('sign-note', ''); showChange($('change').hidden); };

$('change').onsubmit = async (e) => {
  e.preventDefault();
  const pass = $('new-pass').value;
  const problem = passProblem(pass, $('new-pass-again').value);
  if (problem) return note('sign-note', problem);
  $('change-button').disabled = $('change-pass').disabled = true;
  note('sign-note', 'Changing your passphrase');
  let done;
  try {
    // Ask for the old one, so someone at an unlocked page can't lock the owner out.
    if (!await openVault($('old-pass').value, store.get('vault'))) return note('sign-note', "That isn't your current passphrase. Nothing was changed.");
    const fresh = await newLock(pass);
    if (!me) return; // deleted while we were working
    const had = passkeyOn();
    writeVault(fresh); // what's in memory now, so a message that arrived meanwhile is kept
    lock = fresh;
    store.drop('passkey'); // it opens the old one
    done = `Passphrase changed. Use the new one next time you open this page.${had ? ` Face ID and fingerprint are off now, and you can turn them on again. ${DELETE_ENTRY}` : ''}`;
  } catch {
    return note('sign-note', "This browser couldn't save the change, so your old passphrase still works. Free up some space or memory and try again.");
  } finally {
    $('change-button').disabled = $('change-pass').disabled = false;
  }
  moveFocus($('change-pass'), $('change'));
  showChange(false);
  drawPasskey();
  note('sign-note', done);
};

function dropKeys() {
  me?.secretKey?.fill(0);
  me?.seed?.fill(0);
  lock?.key?.fill(0);
  days?.state.fill(0);
  listed = false;
  me = lock = days = null; // a scan still running must not save anything again
  setWorkerKey(null);
  stopWorkers();
}

// The background check has a copy of the key too.
function forgetAndReload() {
  if (canWatch) stopWatch().finally(() => location.reload());
  else location.reload();
}

// Reloading is what clears the messages, contacts and drafts from the page. A scan that gets cut short starts over after the next unlock.
$('lock-now').onclick = () => {
  if (found && !loading && !confirm("This browser is out of space, so your newest messages aren't saved. Lock anyway? They come back when you unlock only if they aired in the last 24 hours and there's space by then.")) return;
  dropKeys();
  for (const form of document.querySelectorAll('form')) form.reset(); // some browsers fill these in again after a reload
  history.scrollRestoration = 'manual';
  history.replaceState({ locked: true }, ''); // so the page comes back at the unlock box, see begin()
  forgetAndReload();
};

let burned = false;
const burn = () => {
  if (!confirm("Delete this call sign, its contacts and its messages from this browser? The recovery key brings back the call sign, but only a backup file brings back the contacts.")) return;
  dropKeys();
  burned = true; // an unlock still running must not save anything again either
  for (const k of ['vault', 'passkey', 'seed', 'inbox', 'erased', 'last', 'checked', 'alerts', 'away', 'only-known']) store.drop(k);
  forgetAndReload();
};
$('burn').onclick = $('burn-locked').onclick = burn;

// ---- contacts

function setTo(sign) {
  $('to').value = sign;
  drawContacts();
}

// A contact who had this name, or is saved under it, with another call sign. Someone else could have claimed it, or the station could be lying.
const otherContact = (name, sign) => contacts.find((x) => (x.nick === name || x.name.toUpperCase() === name) && x.sign !== sign);
// Remembers each contact's vanity name the first time we see it, whatever they're saved as.
function pinNames() {
  const nickOf = (x) => names?.bySign.get(x.sign)?.name;
  if (!contacts.some((x) => !x.nick && nickOf(x))) return;
  contacts = contacts.map((x) => (!x.nick && nickOf(x) ? { ...x, nick: nickOf(x) } : x));
  saveVault();
}

// The call sign someone typed, or the one their name stands for. Null if it's neither, or if the name clashes with a contact.
function signOf(typed) {
  const sign = c.normalizeCallSign(typed);
  if (sign) return sign;
  const found = names?.byName.get(cleanName(typed));
  return found && !otherContact(found.name, found.sign) ? found.sign : null;
}
function whoIs(typed) {
  const found = names?.byName.get(cleanName(typed)) ?? names?.bySign.get(c.normalizeCallSign(typed));
  if (!found) return '';
  if (otherContact(found.name, found.sign)) return `Your contact ${otherContact(found.name, found.sign).name} has a different call sign from the ${found.name} on this station, so nothing will be sent to that name. Pick your contact from the list, or type the call sign.`;
  return contacts.some((x) => x.sign === found.sign) ? `${found.name} is ${found.sign}.` : `${found.name} is ${found.sign}. The first time, check that call sign with them some other way.`;
}

const myName = () => names?.bySign.get(me?.sign)?.name;
const signing = () => Boolean(myName() && !isTwoPerson() && !isByWords() && $('sign-as').checked);
const nameBox = startNames({ $, call, sells: !STATION, getMe: () => (lock ? me : null), myName, claimed: async () => { namesAt = 0; await updateNames(); } });
$('names-link').onclick = () => { if (!$('name-box').hidden) $('name-box').open = true; };
function drawNames() {
  $('names').hidden = !names;
  if (namesKnown) $('names-link').hidden = !names; // until then it stays as the page came, or the top bar would grow a row and push everything down
  // Not before it's saved, or someone could burn tokens for a call sign they then lose.
  $('names-how').hidden = Boolean(lock);
  $('name-box').hidden = !lock || !names;
  $('sign-as-row').hidden = !myName() || isTwoPerson() || isByWords();
  $('sign-as-name').textContent = myName() ?? '';
  $('direct-anon').hidden = Boolean(myName());
  if (linkName && namesKnown && !names?.byName.has(linkName)) note('send-note', noName(linkName));
  drawQr();
  nameBox.draw();
  drawContacts();
}

function drawTo2() {
  const who = whoIs($('to2').value);
  if ($('to2-who').textContent !== who) $('to2-who').textContent = who;
  $('to2-who').hidden = !who;
}
$('to2').oninput = drawTo2;

// Marks the chosen contact, and offers to save a call sign that isn't saved yet.
function drawContacts() {
  const typed = isByWords() ? '' : $('to').value;
  const to = signOf(typed);
  const who = whoIs(typed);
  if ($('to-who').textContent !== who) $('to-who').textContent = who;
  $('to-who').hidden = !who;
  drawTo2();
  $('contacts-box').hidden = !contacts.length || isByWords();
  $('answer-row').hidden = !me || !isByWords();
  $('contacts').replaceChildren(...contacts.map(({ name, sign }) => {
    const li = document.createElement('li');
    const pick = Object.assign(document.createElement('button'), { type: 'button', textContent: name, title: sign });
    pick.setAttribute('aria-pressed', String(sign === to));
    pick.onclick = () => { setTo(sign); $('text').focus(); };
    const remove = Object.assign(document.createElement('button'), { type: 'button', textContent: '\u00d7', className: 'remove' });
    remove.setAttribute('aria-label', `Remove ${name}`);
    remove.onclick = () => {
      if (confirm(`Remove ${name} from your contacts?`)) changeContacts(contacts.filter((x) => x.sign !== sign), `${name} removed.`);
    };
    li.append(pick, remove);
    return li;
  }));
  drawCode(contacts.find((x) => x.sign === to));
  $('save-row').hidden = !me || !to || to === me.sign || contacts.some((x) => x.sign === to);
}

let codeFor = null; // call sign the code word box is showing
function drawCode(contact) {
  $('code-box').hidden = !contact;
  if (contact?.sign !== codeFor) { $('save-code').reset(); $('code-box').open = false; }
  codeFor = contact?.sign ?? null;
  $('text').oninput(); // a proof leaves less room
  if (!contact) return;
  const { name, code } = contact;
  $('code-title').textContent = code ? `Code word saved for ${name}` : `Prove it's you to ${name}`;
  $('code-help').textContent = code
    ? `Your messages to ${name} carry proof that you wrote them, and theirs are marked as proven. Messages that arrived before you'd both saved it stay not proven. If new ones do too, one of you typed it differently.`
    : `Agree on a code word with ${name} in person or on a call, not in a message here. Once you've both saved it, messages between you show who wrote them.`;
  $('save-code').hidden = Boolean(code);
  $('drop-code').hidden = !code;
}

$('save-code').onsubmit = async (e) => {
  e.preventDefault();
  const contact = contacts.find((x) => x.sign === codeFor);
  const word = $('code').value;
  if (!me || !contact) return;
  if ([...cleanCodeWord(word)].length < PASS_MIN) return note('send-note', `Use at least ${PASS_MIN} characters. Four random words work well.`);
  $('code-button').disabled = true;
  note('send-note', 'Saving the code word');
  try {
    const code = hex(await codeKey(word, me.sign, contact.sign));
    if (!me || !contacts.some((x) => x.sign === contact.sign)) return note('send-note', ''); // removed while we were working
    $('save-code').reset();
    changeContacts(contacts.map((x) => (x.sign === contact.sign ? { ...x, code } : x)), `Code word saved for ${contact.name}.`);
  } catch {
    note('send-note', 'This browser ran out of memory. Close some tabs and try again.');
  } finally {
    $('code-button').disabled = false;
  }
};

$('drop-code').onclick = () => {
  const contact = contacts.find((x) => x.sign === codeFor);
  if (!contact || !confirm(`Remove the code word for ${contact.name}? New messages between you won't be proven.`)) return;
  changeContacts(contacts.map(({ code, ...x }) => (code && x.sign !== contact.sign ? { ...x, code } : x)), `Code word removed for ${contact.name}.`);
};

function changeContacts(next, done) {
  const before = contacts;
  contacts = next;
  const saved = saveVault();
  if (!saved) contacts = before;
  drawContacts();
  drawInbox();
  note('send-note', saved ? done : "This browser is out of space, so your contacts weren't changed.");
}

$('to').oninput = drawContacts;
$('save-contact').onsubmit = (e) => {
  e.preventDefault();
  const name = $('name').value.normalize('NFKC').trim();
  const sign = signOf($('to').value);
  if (!name || !sign || !me) return;
  // Two contacts that look the same is how a message goes to the wrong person.
  if (contacts.some((x) => x.name.toLowerCase() === name.toLowerCase())) return note('send-note', `You already have a contact called ${name}. Pick another name.`);
  $('name').value = '';
  const key = invited.get(sign) ?? names?.bySign.get(sign)?.key;
  const nick = names?.bySign.get(sign)?.name;
  changeContacts([...contacts, { name, sign, ...(key && { key: hex(key) }), ...(nick && { nick }) }].sort((a, b) => a.name.localeCompare(b.name)), `${name} saved.`);
};

const invited = new Map(); // call sign -> key, from invite links opened on this page
const knownKey = (sign) => {
  if (sign === me?.sign) return me.publicKey;
  const saved = contacts.find((x) => x.sign === sign)?.key;
  return saved ? unhex(saved) : invited.get(sign) ?? names?.bySign.get(sign)?.key ?? null;
};
// Keeps keys for contacts saved without one, so the station's list isn't needed to reach them again.
function keepKeys(keys) {
  if (!me || !contacts.some((x) => !x.key && keys.get(x.sign))) return;
  contacts = contacts.map((x) => (!x.key && keys.get(x.sign) ? { ...x, key: hex(keys.get(x.sign)) } : x));
  saveVault();
}
// The same for a freq that's about to go, plus who has a daily key, so we notice if it goes missing. Before sending, or a station
// could refuse the freq, leave the key out and get the same words without it. It always saves, or the time would show there was something new.
function keepForSend(keys, daily) {
  if (!me) return;
  contacts = contacts.map((x) => (keys.get(x.sign) ? { ...x, key: x.key ?? hex(keys.get(x.sign)), ...(daily.has(x.sign) && { daily: true }) } : x));
  saveVault();
}

// A link with a vanity name, like #to=NIGHTOWL, opens the send box on its own. The name stays in the browser, and
// it's looked up in the table every page downloads.
let linkName = null;
const noName = (name) => (namesKnown ? `Nobody on this station has the name ${name}. Check the link or the spelling, or use their call sign.` : `Still looking up ${name}. Try again in a few seconds.`);
function openNameLink(name) {
  linkName = name;
  $('main').classList.toggle('direct', Boolean(name));
  $('direct').hidden = $('direct-all').hidden = !name;
  $('send-title').textContent = name ? `Send a freq to ${name}` : 'Transmit';
  if (!name) return;
  if (isByWords()) { $('by-words').checked = false; drawByWords(); }
  if (isTwoPerson()) { $('two-person-toggle').checked = false; $('two-person-toggle').onchange(); }
  note('send-note', '');
  setTo(name);
  drawNames();
}
$('direct-all').onclick = () => { openNameLink(null); $('send-title').scrollIntoView(); };

function readInvite() {
  const name = cleanName(new URLSearchParams(location.hash.slice(1, 2000)).get('to') ?? '');
  if (name) {
    history.replaceState(null, '', location.pathname);
    openNameLink(name);
    return $('send-title').scrollIntoView();
  }
  const invite = c.readInviteLink(location.hash);
  if (invite === undefined) {
    if (!linkName || !location.hash) return;
    openNameLink(null); // a button in the top bar, for a part of the page that was hidden
    return document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }
  openNameLink(null);
  const sign = invite?.sign;
  if (invite?.key) { invited.set(sign, invite.key); keepKeys(invited); }
  history.replaceState(null, '', location.pathname);
  $('send-title').scrollIntoView();
  setTo(sign ?? ''); // a damaged link must not leave someone else's call sign in place
  if (!sign) return note('send-note', 'That invite link is damaged. Ask for a new one.');
  note('send-note', `This call sign came from an invite link. Only trust it as much as whoever gave you the link.${invite.cut ? ' The link was cut short, so it only works while the call sign is on the station\'s list. If sending fails, ask for the whole link.' : ''}`);
}
window.addEventListener('hashchange', readInvite); // a link opened while the page is already up

// ---- sending

const isTwoPerson = () => Boolean($('two-person-toggle')?.checked);
const isByWords = () => $('by-words').checked;
const answering = () => (me && isByWords() && $('answer-too').checked ? answerLine(me.sign) : '');
const codeOf = (sign) => contacts.find((x) => x.sign === sign)?.code;
const left = () => {
  const budget = isByWords() ? c.TEXT_MAX - answering().length : isTwoPerson() ? TWO_PERSON_DAILY_MAX : DAILY_TEXT_MAX - (codeOf(signOf($('to').value)) ? c.PROOF_SIZE : 0) - (signing() ? c.SIGNER_SIZE : 0);
  return budget - c.textSize($('text').value);
};
$('text').oninput = () => {
  $('count').textContent = left() < 0 ? `${-left()} over` : `${left()} left`;
  $('count').classList.toggle('over', left() < 0);
};
$('self').onclick = () => { setTo(me.sign); $('text').focus(); };
if ($('self2')) $('self2').onclick = () => { $('to2').value = me.sign; drawTo2(); $('text').focus(); };
function drawByWords() {
  const on = isByWords();
  if (on && isTwoPerson()) { $('two-person-toggle').checked = false; $('two-person-toggle').onchange(); }
  $('two-person-row').hidden = $('to-row').hidden = $('to-label').hidden = on;
  $('to').required = !on;
  drawNames();
}
$('by-words').onchange = drawByWords;
$('answer-too').onchange = () => $('text').oninput();
$('hand-over-copy').onclick = async () => {
  const text = `I sent you a freq. Go to ${new URL(STATION || location.origin).host}, press "I was given words" and type: ${$('hand-over-words').textContent}`;
  try { await navigator.clipboard.writeText(text); note('send-note', 'Copied. Paste it to your friend.'); }
  catch { note('send-note', "Couldn't copy. Select the words and copy them by hand."); }
};
if ($('two-person-toggle')) {
  $('two-person-toggle').onchange = () => {
    const on = isTwoPerson();
    $('to2-row').hidden = !on;
    $('to2').required = on;
    $('to-label').textContent = on ? 'Officer A call sign (first key half)' : 'Their call sign';
    drawNames();
  };
}

$('sign-as').onchange = () => $('text').oninput();

// The station's call sign list, in blocks. It's kept until the page closes, so sending again only downloads the blocks that changed.
// We always take every block that did, whoever the message is for.
const keyList = [];
async function updateKeyList() {
  const get = async (path, max) => {
    const res = await call(path);
    if (!res.ok) throw Object.assign(new Error(), { status: res.status });
    return readBytes(res, max);
  };
  const index = await get('/api/keys/index', KEY_BLOCKS_MAX * 16);
  keyList.length = Math.floor(index.length / 16);
  const old = [...keyList.keys()].filter((i) => keyList[i]?.tag !== hex(index.subarray(i * 16, i * 16 + 16)));
  while (old.length) {
    await Promise.all(old.splice(0, 4).map(async (i) => {
      const bytes = await get(`/api/keys?block=${i}`, KEY_BLOCK_BYTES);
      const keys = [];
      for (let at = 0; at + c.PUBLIC_KEY_SIZE <= bytes.length; at += c.PUBLIC_KEY_SIZE) keys.push(bytes.subarray(at, at + c.PUBLIC_KEY_SIZE));
      keyList[i] = { tag: hex(index.subarray(i * 16, i * 16 + 16)), keys, signs: keys.map(c.callSign) };
    }));
  }
}

// Today's daily keys, everybody's. Downloaded for every freq, even one that can't use them.
let dayTable = { tag: '', day: 0, keys: new Map() };
async function updateDayTable() {
  const res = await call(`/api/days?have=${dayTable.tag}`);
  if (res.status === 204) return;
  if (!res.ok) throw Object.assign(new Error(), { status: res.status });
  dayTable = readDayTable(await readBytes(res, DAY_TABLE_MAX));
  if (!rightDay()) dayTable.tag = ''; // a made-up day would mark this page too, see readTable()
}
// Another day's key could be one they've deleted, or one that hasn't started and would be kept for weeks.
const rightDay = () => !dayTable.keys.size || [-CLOCK_SLACK, CLOCK_SLACK].some((off) => dayAt(Date.now() + off) === dayTable.day);

let drop = null; // a two-person message that isn't fully sent yet, so trying again finishes it instead of starting a new one
const plainTries = new Set(); // call signs we've tried to send to without a daily key, until the page says so
const NO_ANSWER = "That didn't reach the station. Your message is still here, so try again.";
const TOO_FAST = 'Too much has come from your network in a short time. Your message is still here. Wait a few minutes and try again.';
$('send').onsubmit = async (e) => {
  e.preventDefault();
  const twoP = isTwoPerson();
  const byWords = isByWords();
  const to = byWords ? null : signOf($('to').value);
  const to2 = twoP ? signOf($('to2').value) : null;
  const typed = $('text').value;
  const text = typed.trim();
  // Anything typed while this was sending stays.
  const clearText = () => { if ($('text').value === typed) $('text').value = ''; $('text').oninput(); };
  const code = twoP ? null : codeOf(to);
  const from = me?.sign;
  const as = signing() ? { name: myName(), seed: me.seed.slice(), key: me.publicKey } : null; // a copy, since Lock now wipes the seed
  if (!to && !byWords) return note('send-note', (names || linkName) && cleanName($('to').value) ? whoIs($('to').value) || noName(cleanName($('to').value)) : 'A call sign has 20 letters and numbers. Check it and try again.');
  if (twoP && !to2) return note('send-note', whoIs($('to2').value) || 'Officer B needs a valid 20-character call sign.');
  if (!text) return note('send-note', 'Write something first.');
  if (left() < 0) return note('send-note', 'That message is too long.');
  const ending = answering(); // now, in case the box is changed while we work
  const waiting = () => (wait ? ` The station is busy, so it could take ${wait}.` : '');
  $('send-button').disabled = true;
  note('send-note', twoP ? 'Splitting key and locking two packets' : 'Locking your message');
  try {
    // Made before the first request, so the station sees the same requests with the same gaps as for any other freq.
    const words = byWords && newWords();
    let wordKey = null;
    try { if (words) wordKey = (await wordKeys(words)).publicKey; }
    catch { return note('send-note', 'This browser ran out of memory. Close some tabs and try again.'); }
    // Download the whole list and search it here, so the station never learns who we are looking for.
    try {
      await updateKeyList();
      await updateDayTable();
    } catch (err) {
      if (err.status === 429) return note('send-note', TOO_FAST);
      throw err;
    }
    if (Math.abs(clockSkew) > CLOCK_SLACK) return note('send-note', "Your clock and the station's are more than 5 minutes apart, so nothing was sent. Check the time on your device.");
    if (!rightDay()) return note('send-note', "The station's daily keys are for another day, so nothing was sent. Your message is still here. Try again in a few minutes.");
    // The station could leave a name off the list and watch whether we still send, or time how long we search.
    // So always go through the whole list, always seal something new, and always send it.
    let key = wordKey ?? knownKey(to);
    let key2 = twoP ? knownKey(to2) : null;
    const hadDaily = (sign) => contacts.some((x) => x.sign === sign && x.daily);
    for (const { keys, signs } of keyList) {
      signs.forEach((s, i) => {
        if (s === to) key = keys[i].slice();
        if (twoP && s === to2) key2 = keys[i].slice();
      });
    }
    const postPacket = async (pkt) => {
      const nonce = await solvePowAsync(pkt, powBits);
      return call(`/api/send`, { method: 'POST', body: pkt, headers: { 'X-ColdFreq-PoW': nonce } });
    };
    if (twoP) {
      note('send-note', 'Solving anti-flood stamp and sealing 2 packets');
      if (!(drop && drop.text === text && drop.to === to && drop.to2 === to2)) {
        const { dropId, packetA, packetB } = makeTwoPerson(text);
        drop = { text, to, to2, dropId, halves: [packetA, packetB], through: [false, false], plain: false, first: 0 };
      }
      // Every try sends two new packets, with filler for a half that already got through or can't be sent.
      // Sending an old packet again, or only one, would tell a station that refuses packets and hides names who this is for.
      // Both halves are locked for real and as filler every time, so the work doesn't show which one goes out.
      const locks = [[to, key], [to2, key2]].map(([sign, k], i) => lockTo(k, hadDaily(sign), dayTable, drop.halves[i]));
      const filler = drop.halves.map((half) => lockTo(null, false, dayTable, half));
      const refused = locks.map((l, i) => (drop.through[i] ? null : l.refused));
      const real = !refused.some(Boolean);
      const useful = drop.through.map((done) => real && !done);
      const packets = locks.map((l, i) => (useful[i] ? l : filler[i]).packet);
      keepForSend(new Map([[to, key], [to2, key2]]), new Set([to, to2].filter((_, i) => locks[i].daily)));
      // The one that failed last time goes first, or filler could use up the only send we have left.
      for (const i of drop.first ? [1, 0] : [0, 1]) {
        const packet = packets[i];
        drop.first = i;
        const id = hex(c.fingerprint(packet));
        if (useful[i]) sent.add(id);
        if (useful[i] && !locks[i].daily) drop.plain = true; // now, since a station that says no can still keep it
        const { status } = await postPacket(packet).catch(() => ({ status: 0 }));
        if (status === 202 && useful[i]) drop.through[i] = true;
        if (status !== 202) {
          if (status) sent.delete(id); // with no answer, it may have got there
          if (drop.through.every(Boolean)) break; // only filler was refused, so the message is on its way
          const half = drop.through.includes(true) ? ' One half is already on its way. Send again to finish it.' : '';
          if (status === 429) return note('send-note', TOO_FAST + half);
          if (status === 503) return note('send-note', `The station is crowded and can't take this message now. Your message is still here. Try again later.${half}`);
          return note('send-note', half ? "One half is on its way, but the other didn't reach the station. Your message is still here. Send again to finish it." : NO_ANSWER);
        }
      }
      const { dropId, plain } = drop;
      if (real) drop = null;
      if (!real && !refused.includes('unlisted')) {
        const who = refused.every(Boolean) ? 'either of them' : refused[0] ? 'officer A' : 'officer B';
        return note('send-note', `The station has no working daily key for ${who}, though it should, so ${drop.through.includes(true) ? 'the other half' : 'your message'} wasn't sent. They may not have unlocked ColdFreq for a month, or the station lost it or is hiding it. Ask them to unlock ColdFreq, then try again.`);
      }
      if (!real) return note('send-note', "One of those call signs isn't on the station's list. Check them for typos, or ask that person to unlock ColdFreq or send you their full invite link.");
      clearText();
      return note('send-note', `Two-person drop #${dropId} locked into 2 packets and waiting for a slot.${waiting()}${plain ? " At least one half went out without a daily key, so a recovery key stolen later could still open that half." : ''}`);
    }
    // Proofs use this device's clock. The station could set its own ahead and air the message days later.
    note('send-note', 'Solving anti-flood stamp and locking packet');
    const sentSlot = Math.floor(Date.now() / 1000 / c.SLOT_SECONDS);
    const { packet, daily, refused } = lockTo(key, hadDaily(to), dayTable, text + ending, code && ((body) => prove(unhex(code), from, to, sentSlot, body)), as && ((theirKey, body) => makeSigner(as.seed, as.key, theirKey, sentSlot, body)));
    keepForSend(new Map([[to, key]]), new Set(daily ? [to] : []));
    const id = hex(c.fingerprint(packet));
    sent.add(id);
    if (!words && !daily && !refused && to !== from) plainTries.add(to); // now, since a station that says no can still keep it
    const { status } = await postPacket(packet);
    if (status !== 202) sent.delete(id);
    if (status === 429) return note('send-note', TOO_FAST);
    if (status === 503) return note('send-note', "The station is crowded and can't take this message now. Your message is still here. Try again later.");
    if (status !== 202) throw new Error();
    if (refused === 'no day key') {
      sent.delete(id);
      return note('send-note', "Your freq wasn't sent. The station has no working daily key for them, though it should. They may not have unlocked ColdFreq for a month, or the station lost it or is hiding it. Ask them to unlock ColdFreq, then try again.");
    }
    if (refused) {
      sent.delete(id);
      return note('send-note', "That call sign isn't on the station's list. Check it for typos, or ask its owner to unlock ColdFreq or send you their full invite link.");
    }
    clearText();
    if (words) {
      $('hand-over-words').textContent = words;
      $('hand-over').hidden = false;
      return note('send-note', `Your freq is locked and waiting for a slot.${waiting()} Your friend needs the five words above to open it.`);
    }
    const plain = !plainTries.delete(to) ? '' : daily ? ' An earlier try went out without a daily key, so a recovery key stolen later could still open that copy.' : " They don't have a daily key yet, so a recovery key stolen later could still open it.";
    note('send-note', `Your freq is locked${code ? ' with your proof' : ''}${as ? `, signed ${as.name},` : ''} and waiting for a slot.${waiting()} This page will tell you when it airs.${plain}`);
  } catch {
    note('send-note', NO_ANSWER);
  } finally {
    as?.seed.fill(0);
    $('send-button').disabled = false;
  }
};

// ---- receiver waterfall, S-meter, raw wire inspector & 1-click demo

const scopeCanvas = $('scope');
const scopeCtx = scopeCanvas ? scopeCanvas.getContext('2d') : null;
const wfCanvas = document.createElement('canvas');
wfCanvas.width = 420;
wfCanvas.height = 58;
const wfCtx = wfCanvas.getContext('2d');
let scopeTick = 0;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

function updateSMeter(level) {
  const bars = $('smeter-bars')?.children;
  if (!bars) return;
  const lit = Math.max(1, Math.min(bars.length, Math.round(level * bars.length)));
  for (let i = 0; i < bars.length; i++) {
    bars[i].className = i < lit ? (i >= 8 ? 'hot' : 'lit') : '';
  }
  const labels = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', '+20'];
  if ($('smeter-val')) $('smeter-val').textContent = labels[lit - 1];
}

function drawScope() {
  if (!scopeCtx) return;
  const w = scopeCanvas.width;
  const h = scopeCanvas.height;
  const waveH = 34;
  const wfY = waveH;
  const wfH = h - wfY;
  scopeTick++;

  const slot = slotNow();
  const at = now() - slot * c.SLOT_SECONDS;
  const activeTx = onAir?.slot === slot && at >= 0.4 && at <= MESSAGE_OVER;
  const wave = listening ? readWave() : null;

  let energy = activeTx ? 0.58 + 0.16 * Math.sin(scopeTick * 0.19) : 0.34 + 0.08 * Math.sin(scopeTick * 0.07);
  if (wave) {
    let peak = 0;
    for (let i = 0; i < wave.length; i++) peak = Math.max(peak, Math.abs(wave[i] - 128) / 128);
    energy = Math.min(1, 0.38 + peak * 1.45);
  }
  if (scopeTick % 4 === 0) updateSMeter(energy);

  // Scroll waterfall down by 1px every 2 frames
  if (wfCtx && (!reduceMotion.matches || scopeTick === 1) && scopeTick % 2 === 0) {
    wfCtx.drawImage(wfCanvas, 0, 1);
    const cols = wfCanvas.width;
    const carrierX = Math.floor(cols * 0.285);
    for (let x = 0; x < cols; x += 3) {
      const dist = Math.abs(x - carrierX);
      const carrier = Math.exp(-(dist * dist) / (activeTx ? 260 : 120)) * energy;
      const sideband = Math.exp(-((x - (carrierX + 18)) ** 2) / 90) * (activeTx ? energy * 0.65 : 0.08);
      const noise = Math.random() * 0.14;
      const v = Math.min(1, carrier + sideband + noise);
      const r = Math.floor(22 + v * 228);
      const g = Math.floor(17 + v * 155);
      const b = Math.floor(11 + v * 46);
      wfCtx.fillStyle = `rgb(${r},${g},${b})`;
      wfCtx.fillRect(x, 0, 3, 1);
    }
  }

  scopeCtx.clearRect(0, 0, w, h);
  if (wfCtx) scopeCtx.drawImage(wfCanvas, 0, wfY, w, wfH);

  // Divider line between scope and waterfall
  scopeCtx.strokeStyle = 'rgba(242, 169, 59, 0.22)';
  scopeCtx.lineWidth = 1;
  scopeCtx.beginPath();
  scopeCtx.moveTo(0, wfY);
  scopeCtx.lineTo(w, wfY);
  scopeCtx.stroke();

  // Top waveform
  scopeCtx.strokeStyle = listening ? '#f2a93b' : 'rgba(242, 169, 59, 0.62)';
  scopeCtx.lineWidth = listening ? 1.8 : 1.25;
  scopeCtx.beginPath();
  if (wave) {
    const step = w / (wave.length - 1);
    for (let i = 0; i < wave.length; i++) {
      const v = (wave[i] - 128) / 128;
      const y = waveH / 2 + v * (waveH * 0.44);
      if (i === 0) scopeCtx.moveTo(0, y);
      else scopeCtx.lineTo(i * step, y);
    }
  } else {
    const pts = 120;
    for (let i = 0; i <= pts; i++) {
      const x = (i / pts) * w;
      const amp = activeTx ? 5.5 : 2.2;
      const y = waveH / 2 + Math.sin(i * 0.35 + scopeTick * 0.18) * amp * Math.sin((i / pts) * Math.PI) + (Math.random() - 0.5) * 1.6;
      if (i === 0) scopeCtx.moveTo(x, y);
      else scopeCtx.lineTo(x, y);
    }
  }
  scopeCtx.stroke();
  if (!reduceMotion.matches) requestAnimationFrame(drawScope);
}

function drawWire(raw, label) {
  if (!raw || !$('wire-hex')) return;
  if ($('wire-slot')) $('wire-slot').textContent = `${label} · ${raw.length} B`;
  const kemHex = hex(raw.subarray(0, 1120)).match(/.{1,32}/g).join(' ');
  const bodyHex = hex(raw.subarray(1120)).match(/.{1,32}/g).join(' ');
  const s1 = Object.assign(document.createElement('span'), { className: 'hx-kem', textContent: kemHex + ' ' });
  const s2 = Object.assign(document.createElement('span'), { className: 'hx-body', textContent: bodyHex });
  $('wire-hex').replaceChildren(s1, s2);
}

if ($('wire-toggle')) {
  $('wire-toggle').onclick = () => {
    const open = $('wire-panel').hidden;
    $('wire-panel').hidden = !open;
    $('wire-toggle').setAttribute('aria-expanded', String(open));
    if (open && onAir?.raw) drawWire(onAir.raw, `SLOT #${onAir.slot}`);
  };
}

if ($('scope-frame')) {
  $('scope-frame').onclick = () => $('tune')?.click();
}

if ($('demo-intercept')) {
  $('demo-intercept').onclick = () => {
    const tmp = c.keysFromSeed(c.newSeed());
    const call = c.callSign(tmp.publicKey);
    const msg = `DEMO INTERCEPT FOR ${call}\nSealed in your browser with X-Wing (ML-KEM-768 + X25519), padded to ${c.PACKET_SIZE} bytes, and decrypted locally.\nEveryone hears the 25-digit fingerprint. Only the matching key opens the slip. Create a call sign below to receive real broadcasts.`;
    const pkt = c.seal(tmp.publicKey, msg);
    const dec = c.open(tmp.secretKey, pkt);
    if (!dec) return;
    const slot = slotNow() - 1;
    const id = `demo-${hex(c.fingerprint(pkt)).slice(0, 12)}`;
    opened = [{ slot, id, text: dec.text, demo: true }, ...opened.filter((x) => !String(x.id).startsWith('demo-'))];
    drawWire(pkt, 'DEMO INTERCEPT');
    if ($('wire-panel')?.hidden) $('wire-toggle')?.click();
    $('inbox-section').hidden = false;
    drawInbox();
    $('inbox-section').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
}

function setLiveUI(on) {
  $('receiver')?.setAttribute('data-live', String(on));
  $('lamp')?.classList.toggle('on', on);
  if ($('scope-tag')) $('scope-tag').textContent = on ? 'SIGNAL LOCKED · AUDIO LIVE' : 'STANDBY · CLICK TO UNMUTE';
}

if ($('vol')) {
  setVolume($('vol').value);
  $('vol').oninput = () => setVolume($('vol').value);
}

if ($('voice')) {
  let using = $('voice').value;
  const saved = store.get('voice');
  if (['robot', 'chip'].includes(saved)) {
    $('voice').value = using = saved;
    setVoice(saved);
  }
  $('voice').onchange = async () => {
    const pick = $('voice').value;
    note('voice-note', '');
    try {
      await setVoice(pick);
    } catch {
      if ($('voice').value !== pick) return;
      $('voice').value = using;
      setVoice(using).catch(() => {});
      return note('voice-note', "That voice didn't load. Check your connection and pick it again.");
    }
    if ($('voice').value !== pick) return;
    using = pick;
    try { store.set('voice', pick); } catch { /* storage is full or off, so it lasts until the page closes */ }
    soundSlot = 0; // read the rest of this broadcast in the new voice
    sound();
  };
}

// ---- start

// A phone call, another app or a sleeping computer can stop the sound without asking us.
onRadioState((playing) => {
  if (!listening || playing !== paused) return;
  paused = !playing;
  setLiveUI(playing);
  $('tune').textContent = playing ? 'Tune out' : 'Bring back sound';
  $('tune').setAttribute('aria-pressed', String(playing));
  if (playing) {
    soundSlot = 0; // what was queued is late now, so start again from here
    sound();
  }
});
document.addEventListener('visibilitychange', () => {
  if (paused && !document.hidden) resumeRadio();
});

$('tune').onclick = async () => {
  if (paused) { // start over, since some browsers never bring a stopped one back
    stopRadio();
    paused = listening = false;
    soundSlot = 0;
  }
  if (listening) {
    listening = false;
    soundSlot = 0; // so tuning back in picks up mid-broadcast
    stopRadio();
    setLiveUI(false);
  } else {
    $('tune').disabled = true;
    try {
      const started = await startRadio();
      if (!started) { $('tune').disabled = false; return; }
      listening = introDue = true;
      setLiveUI(true);
      sound();
    } catch {
      $('tune').disabled = false;
      $('tune').textContent = 'No sound. Try again';
      return;
    }
    $('tune').disabled = false;
  }
  $('tune').textContent = listening ? 'Tune out' : 'Tune in';
  $('tune').setAttribute('aria-pressed', String(listening));
};

function begin() {
  const plain = readRecoveryKey(store.get('seed') ?? '')?.seed;
  if (store.get('vault')) {
    show('locked');
    drawPasskey();
    if (canWatch) watching().then((on) => { $('away-locked').hidden = !on; });
    if (history.state?.locked) {
      history.replaceState(null, '');
      justLocked = true;
      $('sign-title').focus();
    }
    return;
  }
  if (!plain) return show('no-sign');
  choosePassphrase({ seed: plain, inbox: store.get('inbox') ?? [], erased: store.get('erased') ?? [], from: slotNow() - KEEP, done: `Your call sign is locked now. ${KEEP_KEY}` });
  $('upgrade').hidden = false;
  $('settings').open = true;
}

// One tab at a time. Two would overwrite each other's vault, undoing a new passphrase or a delete.
// The browser frees the lock when the tab closes, and the next one in line carries on.
if (navigator.locks) {
  const waiting = setTimeout(() => show('busy'), 500);
  navigator.locks.request('numbers-station', () => {
    clearTimeout(waiting);
    begin();
    return new Promise(() => {});
  });
} else {
  show('insecure'); // browsers only offer locks on https and localhost
}
const checkPuzzle = startPuzzle({
  store,
  now: () => now() * 1000,
  address: STATION || location.origin,
  async load(n) {
    const res = await call(`/api/puzzle${n ? `?n=${n}` : ''}`);
    if (res.status !== 200 && res.status !== 204) throw new Error('puzzle');
    return res.status === 200 ? JSON.parse(new TextDecoder().decode(await readBytes(res, 10_000))) : null;
  },
});
if ($('origin-toggle')) {
  const togglePanel = (panelId, btnId, otherPanelId, otherBtnId, open) => {
    $(panelId).hidden = !open;
    $(btnId).setAttribute('aria-expanded', String(open));
    if (open && $(otherPanelId)) {
      $(otherPanelId).hidden = true;
      $(otherBtnId)?.setAttribute('aria-expanded', 'false');
    }
  };
  $('origin-toggle').onclick = () => togglePanel('origin-panel', 'origin-toggle', 'lab-panel', 'lab-toggle', $('origin-panel').hidden);
  if ($('origin-close')) $('origin-close').onclick = () => { togglePanel('origin-panel', 'origin-toggle', 'lab-panel', 'lab-toggle', false); $('origin-toggle').focus(); };
  if ($('lab-toggle')) $('lab-toggle').onclick = () => togglePanel('lab-panel', 'lab-toggle', 'origin-panel', 'origin-toggle', $('lab-panel').hidden);
  if ($('lab-close')) $('lab-close').onclick = () => { togglePanel('lab-panel', 'lab-toggle', 'origin-panel', 'origin-toggle', false); $('lab-toggle').focus(); };
  if ($('lab-wire')) $('lab-wire').onclick = () => {
    togglePanel('lab-panel', 'lab-toggle', 'origin-panel', 'origin-toggle', false);
    if ($('wire-panel')?.hidden) $('wire-toggle')?.click();
    $('wire-toggle')?.focus({ preventScroll: true });
    $('wire-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  if ($('lab-demo')) $('lab-demo').onclick = () => {
    togglePanel('lab-panel', 'lab-toggle', 'origin-panel', 'origin-toggle', false);
    $('demo-intercept')?.focus({ preventScroll: true });
    $('demo-intercept')?.click();
  };
}

const checkExercise = startExercise({
  store,
  now: () => now() * 1000,
  address: STATION || location.origin,
  async load() {
    const res = await call('/api/exercise');
    if (res.status !== 200 && res.status !== 204) throw new Error('exercise');
    if (res.status === 204) return null;
    const data = JSON.parse(new TextDecoder().decode(await readBytes(res, 20_000)));
    if (!Array.isArray(data?.stages) || !Array.isArray(data.roster)) throw new Error('exercise');
    return data;
  },
  async submitClear(payload) {
    const res = await call('/api/exercise/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status === 409) return { ok: false, error: new TextDecoder().decode(await readBytes(res, 100)) === 'taken' ? "That name is on the roster already. If it isn't yours, pick another." : 'The roster for this exercise is full.' };
    if (res.status === 429) return { ok: false, error: 'Too many attempts from your network. Try again in a few minutes.' };
    if (!res.ok) return { ok: false, error: 'Station rejected the proof.' };
    return JSON.parse(new TextDecoder().decode(await readBytes(res, 20_000)));
  },
});
last = slotNow() - LOG_ROWS;
drawScope();
drawInbox();
readInvite();
update();
setInterval(frame, 100);
