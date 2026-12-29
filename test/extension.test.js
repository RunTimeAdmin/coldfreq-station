// The zip for the Chrome Web Store, and what the extension does with tabs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { crc32, inflateRawSync } from 'node:zlib';
import { zipFolder } from '../tools/zip.mjs';

function unzip(zip) {
  const end = zip.length - 22, files = {};
  assert.equal(zip.toString('latin1', end, end + 4), 'PK\x05\x06');
  let at = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n; n--) {
    assert.equal(zip.toString('latin1', at, at + 4), 'PK\x01\x02');
    const [sum, packed, size] = [16, 20, 24].map((i) => zip.readUInt32LE(at + i));
    const nameLength = zip.readUInt16LE(at + 28), start = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    assert.equal(zip.toString('latin1', start, start + 4), 'PK\x03\x04');
    assert.equal(zip.toString('utf8', start + 30, start + 30 + nameLength), name);
    const data = inflateRawSync(zip.subarray(start + 30 + nameLength, start + 30 + nameLength + packed));
    assert.equal(data.length, size);
    assert.equal(crc32(data), sum);
    files[name] = data;
    at += 46 + nameLength;
  }
  assert.equal(at, end);
  return files;
}

test('a zip holds every file, unchanged, and comes out the same twice', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zip-'));
  mkdirSync(join(dir, 'in/side'), { recursive: true });
  const files = { 'manifest.json': Buffer.from('{}'), 'empty.txt': Buffer.alloc(0), 'in/side/b.bin': Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251)) };
  for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
  const zip = zipFolder(dir);
  assert.deepEqual(unzip(zip), files);
  assert.deepEqual(zipFolder(dir), zip);
});

// Runs background.js with a stand-in for Chrome. Returns where each tab was sent.
async function run(open, event, press) {
  const sent = {};
  let updated, click, alarm, tapped, checked;
  const on = { addListener() {} };
  const chrome = {
    runtime: { getURL: (p) => `chrome-extension://me/${p}`, getManifest: () => ({ host_permissions: ['https://station.example/*', 'http://station.example/*'] }), onMessage: on, getContexts: async () => press ?? [] },
    action: { onClicked: { addListener: (f) => { click = f; } } },
    alarms: { onAlarm: { addListener: (f) => { alarm = f; } } },
    windows: { update: async (id, { focused }) => { sent.window = focused && id; } },
    tabs: { onUpdated: { addListener: (f) => { updated = f; } }, query: async () => open, update: (id, { url, active }) => { sent[id] = url ?? (active && 'front'); }, create: ({ url }) => { sent.created = url; } },
  };
  vm.runInNewContext(readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8'), { chrome, URL, importScripts: (f) => assert.equal(f, 'watch.js'), watch: { check: (at) => { checked = at; } }, addEventListener: (_, f) => { tapped = f; } });
  await new Promise(setImmediate);
  alarm();
  assert.equal(checked, 'https://station.example');
  if (press) {
    await click();
    const first = { ...sent };
    let opening;
    tapped({ notification: { close() {} }, waitUntil: (p) => { opening = p; } });
    await opening;
    assert.deepEqual(sent, first, 'clicking an alert does the same');
  }
  if (event) updated(event.id, { status: event.status }, event);
  return sent;
}
const OURS = 'chrome-extension://me/index.html';

test('a visit to the station opens our page and keeps the invite', async () => {
  assert.deepEqual(await run([], { id: 1, status: 'loading', url: 'https://station.example/#abc' }), { 1: `${OURS}#abc` });
  assert.deepEqual(await run([], { id: 1, status: 'complete', url: 'http://station.example/guide.html', title: 'station.example' }), { 1: OURS });
});

test('other sites are left alone, even with a similar address', async () => {
  for (const url of [undefined, 'https://station.example.evil.test/', 'https://evil.test/?https://station.example/']) {
    assert.deepEqual(await run([], { id: 1, status: 'loading', url }), {});
  }
});

test('on starting, it takes tabs Chrome blocked and leaves a working website tab', async () => {
  const url = 'https://station.example/#abc';
  assert.deepEqual(await run([{ id: 1, url, title: 'station.example' }, { id: 2, url, title: 'ColdFreq: secret messages' }]), { 1: `${OURS}#abc` });
});

test('the toolbar button goes back to an open page instead of opening a second one', async () => {
  assert.deepEqual(await run([], null, []), { created: OURS });
  assert.deepEqual(await run([], null, [{ tabId: 4, windowId: 2, documentUrl: 'chrome-extension://me/guide.html' }]), { created: OURS });
  assert.deepEqual(await run([], null, [{ tabId: 5, windowId: 3, documentUrl: `${OURS}#abc` }]), { 5: 'front', window: 3 });
});
