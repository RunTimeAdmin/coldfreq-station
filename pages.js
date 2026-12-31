// The pages of somebody else's station. The ones in public/ are coldfreq.com's: its owner, contact address, privacy page and token.
// A page marks what's only ours with <!--ours--> ... <!--/ours-->, and what another station shows in its place with <!--theirs ... -->.
import { readFileSync } from 'node:fs';

const at = (file) => new URL(`./public/${file}`, import.meta.url);
const OURS = 'coldfreq.com';
const ONLY_OURS = ['token.html', 'privacy.html', 'terms.html', 'contact.html', 'sitemap.xml'];
const escape = (text) => text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

// What the owner said about their station, from its settings. host is its public name, or '' on somebody's own PC.
export function readStation(env, host) {
  const read = (name, max) => {
    const text = (env[name] ?? '').trim();
    if (text.length > max) throw new Error(`${name} can't be longer than ${max} characters`);
    return text;
  };
  return { host, name: read('STATION_NAME', 24) || 'ColdFreq', owner: read('STATION_OWNER', 80), contact: read('STATION_CONTACT', 200) };
}
export const isOurs = (hosts) => hosts.has(OURS);

function contactLink(contact) {
  const href = /^[^\s@:/?&#%]+@[^\s@:/?&#%]+$/.test(contact) ? `mailto:${contact}` : /^https:\/\/\S+$/.test(contact) ? contact : null;
  return href ? `<a href="${escape(href)}" rel="noopener noreferrer">${escape(contact)}</a>` : escape(contact);
}

// The token page has a place for how many tokens are left, in millionths. The extension's copy has no station to fill it, so it says nothing.
export const SUPPLY_AT_LAUNCH = 1e15;
export function withSupply(html, supply) {
  if (!supply) return html;
  const left = Math.round(supply.units / 1e6), burned = SUPPLY_AT_LAUNCH / 1e6 - left;
  const count = (n) => n.toLocaleString('en-US');
  const when = new Date(supply.at).toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC', hourCycle: 'h23' });
  return html.replace('<!--supply-->', `<section aria-labelledby="supply">
    <h2 id="supply">How many are left</h2>
    <p>There were 1 billion COLDFREQ at launch. ${count(burned)} of them (${(Math.floor(burned / 1e6) / 10).toFixed(1)}%) have been burned, which leaves <b>${count(left)}</b>. We read that from Solana on ${when} UTC. Burning tokens doesn't mean the price will go up.</p>
  </section>`);
}

// One page for somebody else's station.
export function theirPage(html, { host, name, owner, contact }) {
  const fill = {
    NAME: escape(name),
    HOST: escape(host || 'this station'),
    OWNER: owner ? `This station is run by ${escape(owner)}.` : "Whoever runs this station hasn't said who they are.",
    CONTACT: contact ? `To reach them: ${contactLink(contact)}.` : "They haven't left a way to reach them here.",
  };
  return html
    .replace(/<!--ours-->.*?<!--\/ours-->/gs, '')
    .replace(/<!--theirs\s(.*?)-->/gs, '$1')
    .replace(/<strong>COLDFREQ<\/strong>/g, '<strong class="station-name">{{NAME}}</strong>')
    .replace('<title>ColdFreq:', '<title>{{NAME}}:')
    .replaceAll(OURS, '{{HOST}}')
    .replace(/\{\{([A-Z]+)\}\}/g, (_, key) => fill[key]);
}

// Every file that differs from public/: its text, or null if this station doesn't have it.
export function theirPages(station) {
  const pages = new Map(ONLY_OURS.map((file) => [file, null]));
  for (const file of ['index.html', 'guide.html', 'about.html', '404.html']) pages.set(file, Buffer.from(theirPage(readFileSync(at(file), 'utf8'), station)));
  pages.set('app.webmanifest', Buffer.from(JSON.stringify({ ...JSON.parse(readFileSync(at('app.webmanifest'), 'utf8')), name: station.name, short_name: station.name })));
  pages.set('robots.txt', Buffer.from(readFileSync(at('robots.txt'), 'utf8').replace(/^Sitemap:.*$/m, '').trimEnd() + '\n'));
  return pages;
}
