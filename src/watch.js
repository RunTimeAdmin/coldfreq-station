// Alerts for the extension while its page is closed or locked. This runs in the extension's background, once a minute.
// The page leaves the key in chrome.storage.session, which the browser keeps in memory and never writes to disk.
import { SLOT_SECONDS, open } from './crypto.js';
import { FEED_MAX, readBytes, readFeed } from './feed.js';

export const UNLOCKED = 'coldfreq-unlocked'; // a lock the page holds while it can give alerts itself
const AGAIN = 10; // slots to go back if the station's clock did
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (text) => Uint8Array.from(text.match(/../g), (h) => parseInt(h, 16));

// at is written on its own, so a check that's still running can't put back a key the page has just wiped.
export async function startWatch(secretKey, since) {
  await chrome.storage.session.set({ key: hex(secretKey), at: { since, found: false } });
  await chrome.alarms.create('watch', { delayInMinutes: 1, periodInMinutes: 1 });
}
export async function stopWatch() {
  await chrome.storage.session.remove(['key', 'at']);
  await chrome.alarms.clear('watch');
}
export const watching = async () => Boolean((await chrome.storage.session.get('key')).key);

const pageUnlocked = async () => (await navigator.locks.query()).held.some(({ name }) => name === UNLOCKED);

const showHere = (title, options) => self.registration.showNotification(title, options);
let busy = false;
export async function check(station, show = showHere) {
  if (busy) return;
  busy = true;
  let secretKey;
  try {
    const { key, at } = await chrome.storage.session.get(['key', 'at']);
    if (!key || Notification.permission !== 'granted') return await stopWatch();
    if (await pageUnlocked()) return;
    let { since, found } = at;
    secretKey = unhex(key);
    // Every packet gets downloaded and tried, and a find changes nothing until the requests are done,
    // or the station could tell from the next one whose broadcast it was.
    for (let tries = 0; tries < 60; tries++) { // a whole day takes about 25
      const res = await fetch(`${station}/api/broadcasts?since=${since}`, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) break;
      const latest = Math.floor(Number(res.headers.get('X-Station-Time')) / 1000 / SLOT_SECONDS);
      if (!(latest > 0)) break;
      if (since > latest + 1) { since = latest - AGAIN; continue; }
      const before = since;
      for (const { slot, packets } of readFeed(await readBytes(res, FEED_MAX))) {
        if (slot <= since || slot > latest + 1) continue; // each slot once, in order and not from the future
        for (const packet of packets) if (open(secretKey, packet)) found = true;
        since = slot;
      }
      if (!await watching()) break; // the page wiped the key while we were asking, so leave nothing behind
      await chrome.storage.session.set({ at: { since, found } });
      if (since === before || since >= latest) break;
    }
    if (!found || !await watching() || await pageUnlocked()) return;
    // No icon, image or sound here either, for the reason given in app.js.
    await show('ColdFreq', { body: "You've got a freq. Open ColdFreq to read it.", tag: 'coldfreq', renotify: true });
    await chrome.storage.session.set({ at: { since, found: false } });
  } catch { /* offline, or a bad reply. The next check starts from the same place */
  } finally {
    secretKey?.fill(0);
    busy = false;
  }
}
