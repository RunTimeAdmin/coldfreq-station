// Runs src/app.js in Node with a stand-in page, so tests can watch every request it makes.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

class El {
  constructor(tag = 'div') {
    const names = new Set();
    Object.assign(this, { tag, children: [], style: {}, dataset: {}, attrs: {}, hidden: false, value: '', className: '', own: '' });
    this.classList = { add: (x) => names.add(x), remove: (x) => names.delete(x), contains: (x) => names.has(x), toggle: (x, on = !names.has(x)) => (on ? names.add(x) : names.delete(x)) };
  }
  get textContent() { return this.own + this.children.map((x) => x.textContent ?? x).join(''); }
  set textContent(x) { this.own = String(x); this.children = []; }
  append(...n) { this.children.push(...n); }
  replaceChildren(...n) { this.own = ''; this.children = n; }
  setAttribute(k, v) { this.attrs[k] = v; }
  getAttribute(k) { return this.attrs[k]; }
  removeAttribute(k) { delete this.attrs[k]; }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  contains() { return false; }
  addEventListener() {} focus() {} reset() {} scrollIntoView() {}
  getContext() { return null; }
  submit() { return this.onsubmit({ preventDefault() {} }); }
}

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
let opened = 0;
let timers = [];
const closeLast = () => { timers.forEach(clearInterval); timers = []; };

// answer({ path, since, body }) plays the station: { status, body, time }, or a promise that never settles.
// time is the station's clock in milliseconds, the same as ours if left out.
// The call sign list is one block unless a test answers /api/keys/index itself. Its index comes from that block.
// here is the station's address as the extension has it, or '' for the website.
// worker stands in for the browser's Worker. Without one the page does that work itself.
// Opening a page closes the last one. storage is a Map, so a second page can start with what the first one left.
export async function openPage(storage, answer, here = 'https://station.test', worker = undefined) {
  closeLast();
  const els = {};
  for (const [tag, name, id] of html.matchAll(/<(\w+)[^>]*?\sid="([^"]+)"[^>]*>/g)) {
    els[id] = new El(name);
    els[id].hidden = /\shidden[\s>]/.test(tag);
  }
  const requests = [];
  const realInterval = globalThis.setInterval;
  define('localStorage', { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => { if (storage.full?.(k)) throw new Error('full'); storage.set(k, String(v)); }, removeItem: (k) => storage.delete(k) });
  const listeners = {}, clicked = [], icon = new El('link');
  define('document', { getElementById: (id) => els[id] ?? null, documentElement: { dataset: { station: here } }, createElement: (tag) => new El(tag), querySelector: (what) => (what === 'link[rel="icon"]' ? icon : null), querySelectorAll: () => [], addEventListener(name, run) { if (name === 'click') clicked.push(run); }, hidden: false, activeElement: null });
  define('location', { hash: '', pathname: '/', origin: 'https://station.test', reload() {} });
  define('window', { addEventListener(name, run) { listeners[name] = run; } });
  define('history', { replaceState() {} });
  define('matchMedia', () => ({ matches: true }));
  define('requestAnimationFrame', () => 0);
  define('confirm', () => true);
  define('ResizeObserver', class { observe() {} });
  define('navigator', { locks: { request: (_, work) => work() } });
  define('Worker', worker);
  define('setInterval', (...args) => { const t = realInterval(...args).unref(); timers.push(t); return t; });
  define('fetch', async (address, { body } = {}) => {
    const url = new URL(address, 'https://station.test');
    const request = { path: url.pathname, since: Number(url.searchParams.get('since')), block: Number(url.searchParams.get('block')), body };
    requests.push(request);
    let reply = await answer(request);
    if (request.path === '/api/keys/index' && !reply.index) {
      reply = await answer({ ...request, path: '/api/keys' });
      if (reply.body) reply = { ...reply, body: createHash('sha256').update(reply.body).digest().subarray(0, 16) };
    }
    return new Response(reply.body ?? null, { status: reply.status ?? 200, headers: { 'X-Station-Time': String(reply.time ?? Date.now()), 'X-ColdFreq-PoW-Bits': '0', 'X-Station-Wait': String(reply.wait ?? 0) } });
  });
  await import(`../src/app.js?page=${++opened}`);
  globalThis.setInterval = realInterval;
  return { $: (id) => els[id], fire: (name, e) => listeners[name](e), icon, click: () => clicked.forEach((run) => run()), requests, close: closeLast };
}
