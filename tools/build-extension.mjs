// Builds the browser extension into dist/extension. It carries the whole app, so the station only supplies data.
// STATION=https://station.example node tools/build-extension.mjs
// Somebody else's station also reads STATION_NAME, STATION_OWNER and STATION_CONTACT, as server.js does.
// With --store it makes a zip for the Chrome Web Store in dist/ instead, for coldfreq.com unless STATION says otherwise.
// With --firefox it makes the Firefox version and its zip, also for coldfreq.com.
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { isOurs, readStation, theirPage } from '../pages.js';
import { zipFolder } from './zip.mjs';

const firefox = process.argv.includes('--firefox');
const store = process.argv.includes('--store');
const station = new URL(process.env.STATION ?? (store || firefox ? 'https://coldfreq.com' : 'http://localhost:5195'));
if (station.protocol !== 'https:' && (store || station.hostname !== 'localhost')) throw new Error('STATION must be an https address');
// Links may use plain http even when the station doesn't.
const pages = [...new Set([station.origin, `http://${station.host}`])].map((origin) => `${origin}/*`);
const at = (path) => new URL(`../${path}`, import.meta.url);
const folder = firefox ? 'dist/firefox' : store ? 'dist/store' : 'dist/extension';
const out = (path) => at(`${folder}/${path}`);
const { version } = JSON.parse(readFileSync(at('package.json')));

rmSync(out(''), { recursive: true, force: true });
mkdirSync(out(''), { recursive: true });
const about = isOurs(new Set([station.hostname])) ? null : readStation(process.env, station.hostname);
if (about) for (const name of ['guide.html', 'about.html']) writeFileSync(out(name), theirPage(readFileSync(at(`public/${name}`), 'utf8'), about));
else for (const name of ['guide.html', 'token.html', 'privacy.html', 'terms.html', 'contact.html']) cpSync(at(`public/${name}`), out(name));
for (const name of ['app.js', 'worker.js', 'style.css', 'icon.svg', 'fonts', 'voice']) cpSync(at(`public/${name}`), out(name), { recursive: true });
for (const name of [...(firefox ? [] : ['background.js', 'takeover.js']), 'icon-16.png', 'icon-32.png', 'icon-48.png', 'icon-128.png']) cpSync(at(`extension/${name}`), out(name));
const bundle = (from, to, options) => buildSync({ entryPoints: [fileURLToPath(at(from))], bundle: true, minify: true, format: 'iife', target: 'es2022', outfile: fileURLToPath(out(to)), ...options });
if (firefox) {
  bundle('extension/firefox-background.js', 'background.js', { define: { STATION: JSON.stringify(station.origin) } });
  for (const name of ['start.js', 'fetch.js']) cpSync(at(`extension/firefox-${name}`), out(name));
} else bundle('src/watch.js', 'watch.js', { globalName: 'watch' });

let page = readFileSync(at('public/index.html'), 'utf8');
if (about) page = theirPage(page, about);
const swap = (from, to) => {
  if (page.split(from).length !== 2) throw new Error(`index.html changed, expected one: ${from}`);
  page = page.replace(from, () => to);
};
swap('<html lang="en">', `<html lang="en" data-station="${station.origin}">`);
swap(page.match(/<div><dt>You have to trust this site<\/dt>.*?<\/div>/s)?.[0] ?? 'trust section',
  "<div><dt>You have to trust this extension</dt><dd>The code came with the extension, so the station can't change it. Whoever publishes the extension could still put harmful code in an update.</dd></div>");
swap(page.match(/<link rel="apple-touch-icon".*?<link rel="manifest"[^>]*>\r?\n/s)?.[0] ?? 'home screen links', ''); // it's already installed
swap(page.match(/<p class="phone-note">.*?<\/p>\r?\n/s)?.[0] ?? 'phone note', '');
if (!about) swap(page.match(/<section class="token".*?<\/section>/s)?.[0] ?? 'token section', ''); // it's for visitors to the website
// The store doesn't allow some kinds of payment, so names are bought on the website. A finished burn can still be claimed here.
swap('Get a call sign and set its passphrase, or unlock yours, and the form shows up here.', "You get one on the website, and it works here too.");
swap(page.match(/<div id="name-pay" hidden>.*?<\/div>(?=\s*<p id="name-paid")/s)?.[0] ?? 'payment steps', `<div id="name-pay">
            <p>The extension doesn't sell names. You can get one for this call sign on the website:</p>
            <ol>
              <li>Press <b>Show recovery key</b> above and save the key.</li>
              <li>Open a private${firefox ? '' : ' (Incognito)'} window and go to ${station.host}. ${firefox ? "The extension doesn't run" : 'The extension is normally off'} there, so you get the website.</li>
              <li>Under <b>I already have one</b>, restore your call sign with that key, then press <b>NAMES</b>.</li>
            </ol>
            <p class="hint">Once your burn is in, you can claim the name there or here.</p>
          </div>`);
if (firefox) swap('src="/app.js"', 'src="/start.js"');
writeFileSync(out('index.html'), page);

// A redirect rule would be simpler, but it loses the call sign and fails on links from other sites.
if (!firefox) writeFileSync(out('rules.json'), JSON.stringify(pages.map((address, i) => ({
  id: i + 1, action: { type: 'block' }, condition: { urlFilter: `|${address}`, resourceTypes: ['main_frame'] },
}))));

const icons = { 16: 'icon-16.png', 32: 'icon-32.png', 48: 'icon-48.png', 128: 'icon-128.png' };
writeFileSync(out('manifest.json'), JSON.stringify({
  manifest_version: 3,
  name: 'ColdFreq',
  version,
  description: 'Send locked messages over a numbers station. Everyone gets every broadcast, and only the right key opens one.',
  ...(!firefox && { minimum_chrome_version: '116' }), // getContexts
  // Fixes the extension's ID, which server.js has to know. This is the public key the Chrome Web Store gave ColdFreq.
  // The store adds it by itself, so a store build has none.
  ...(!store && !firefox && { key: readFileSync(at('extension/key.txt'), 'utf8').trim() }),
  icons,
  action: { default_title: 'Open ColdFreq', default_icon: icons, ...(firefox && { default_area: 'navbar' }) },
  ...(firefox ? {
    // The ID is how Firefox matches updates to this extension, so it can't change once it's published.
    // The data is what Firefox lists when somebody installs it: locked messages, and call signs with the names people pick.
    browser_specific_settings: { gecko: { id: `coldfreq@${station.hostname}`, strict_min_version: '140.0', data_collection_permissions: { required: ['personalCommunications', 'personallyIdentifyingInfo'] } } },
    incognito: 'not_allowed', // Mozilla doesn't let extensions save anything from a private window
    background: { scripts: ['background.js'] },
    permissions: ['webRequest', 'webRequestBlocking', 'alarms', 'storage', 'notifications'],
    host_permissions: [`*://${station.hostname}/*`], // Firefox ignores one with a port
  } : {
    background: { service_worker: 'background.js' },
    permissions: ['declarativeNetRequestWithHostAccess', 'alarms', 'storage'],
    host_permissions: pages,
    declarative_net_request: { rule_resources: [{ id: 'station', enabled: true, path: 'rules.json' }] },
    // Stops a site that opened this tab from swapping it for a fake later.
    cross_origin_opener_policy: { value: 'same-origin' },
    content_scripts: [{ matches: pages, js: ['takeover.js'], run_at: 'document_start' }],
  }),
  content_security_policy: {
    extension_pages: `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self' ${station.origin}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  },
}, null, 2));
// Git on Windows ends lines its own way. Make them all the same, so a build from the same source matches on any computer.
for (const f of readdirSync(out(''), { recursive: true, withFileTypes: true })) {
  if (!f.isFile() || !/\.(js|css|html|svg|json|txt)$/.test(f.name)) continue;
  const path = join(f.parentPath, f.name);
  writeFileSync(path, readFileSync(path, 'utf8').replaceAll('\r\n', '\n'));
}
const zip = `dist/coldfreq-${firefox ? 'firefox-' : ''}${version}.zip`;
if (store || firefox) writeFileSync(at(zip), zipFolder(fileURLToPath(out(''))));
console.log(`Extension ${version} for ${station.origin} is in ${store || firefox ? zip : folder}`);
