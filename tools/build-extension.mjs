// Builds the browser extension into dist/extension. It carries the whole app, so the station only supplies data.
// STATION=https://station.example node tools/build-extension.mjs
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const station = new URL(process.env.STATION ?? 'http://localhost:5195');
if (station.protocol !== 'https:' && station.hostname !== 'localhost') throw new Error('STATION must be an https address');
// Links may use plain http even when the station doesn't.
const pages = [...new Set([station.origin, `http://${station.host}`])].map((origin) => `${origin}/*`);
const at = (path) => new URL(`../${path}`, import.meta.url);
const out = (path) => at(`dist/extension/${path}`);
const { version } = JSON.parse(readFileSync(at('package.json')));

rmSync(out(''), { recursive: true, force: true });
mkdirSync(out(''), { recursive: true });
for (const name of ['guide.html', 'privacy.html', 'terms.html', 'contact.html', 'app.js', 'worker.js', 'style.css', 'icon.svg', 'fonts', 'voice']) cpSync(at(`public/${name}`), out(name), { recursive: true });
for (const name of ['background.js', 'takeover.js', 'icon.png']) cpSync(at(`extension/${name}`), out(name));

let page = readFileSync(at('public/index.html'), 'utf8');
const swap = (from, to) => {
  if (page.split(from).length !== 2) throw new Error(`index.html changed, expected one: ${from}`);
  page = page.replace(from, () => to);
};
swap('<html lang="en">', `<html lang="en" data-station="${station.origin}">`);
swap(page.match(/<div><dt>You have to trust this site<\/dt>.*?<\/div>/s)?.[0] ?? 'trust section',
  "<div><dt>You have to trust this extension</dt><dd>The code came with the extension, so the station can't change it. Whoever publishes the extension could still put harmful code in an update.</dd></div>");
writeFileSync(out('index.html'), page);

// A redirect rule would be simpler, but it loses the call sign and fails on links from other sites.
writeFileSync(out('rules.json'), JSON.stringify(pages.map((address, i) => ({
  id: i + 1, action: { type: 'block' }, condition: { urlFilter: `|${address}`, resourceTypes: ['main_frame'] },
}))));

writeFileSync(out('manifest.json'), JSON.stringify({
  manifest_version: 3,
  name: 'ColdFreq',
  version,
  description: 'Post-quantum HF numbers station. A voice reads numbers all day; only the matching key can open each broadcast.',
  minimum_chrome_version: '110',
  // Fixes the extension's ID, which server.js has to know. The private half was never saved.
  // A store gives its own key: put that here and its ID in EXTENSIONS.
  key: readFileSync(at('extension/key.txt'), 'utf8').trim(),
  icons: { 128: 'icon.png' },
  action: { default_title: 'Open ColdFreq' },
  background: { service_worker: 'background.js' },
  permissions: ['declarativeNetRequestWithHostAccess', 'webRequest'],
  host_permissions: pages,
  declarative_net_request: { rule_resources: [{ id: 'station', enabled: true, path: 'rules.json' }] },
  // Stops a site that opened this tab from swapping it for a fake later.
  cross_origin_opener_policy: { value: 'same-origin' },
  content_scripts: [{ matches: pages, js: ['takeover.js'], run_at: 'document_start' }],
  content_security_policy: {
    extension_pages: `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self' ${station.origin}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  },
}, null, 2));
console.log(`Extension ${version} for ${station.origin} is in dist/extension`);
