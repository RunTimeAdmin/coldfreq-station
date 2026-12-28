// Limits per network, held in memory only. Nothing here is written to disk or logged.
import { BlockList, isIP } from 'node:net';

// How many times one network's allowance a wider block gets, so renting a block of addresses doesn't count as many visitors.
const BLOCK_V4 = 16; // a /24
const BLOCKS_V6 = [4, 64]; // a /48 and a /32
const FAIR = 1 / 4; // the part of the room left for replies that one network may hold
const ENTRIES_MAX = 50_000; // per rule

// Addresses of our own proxies, such as "10.0.0.1, 2001:db8::/32". A typo stops the station from starting.
export function parseProxies(text = '') {
  const list = new BlockList();
  for (const item of text.split(',').map((s) => s.trim()).filter(Boolean)) {
    const [address, prefix] = item.split('/');
    const family = isIP(address) === 6 ? 'ipv6' : 'ipv4';
    if (prefix === undefined) list.addAddress(address, family);
    else list.addSubnet(address, /^\d+$/.test(prefix) ? Number(prefix) : NaN, family);
  }
  return list;
}

const clean = (address = '') => address.trim().replace(/%.*$/, '').replace(/^::ffff:(?=\d+\.)/i, '');

// The visitor's address. X-Forwarded-For is only believed as far as our own proxies wrote it:
// read from the right, stopping at the first address that isn't one of them.
export function visitorAddress(peer, forwarded, proxies) {
  let address = clean(peer);
  const trusted = () => proxies.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
  if (!forwarded || !isIP(address) || !trusted()) return address;
  const hops = forwarded.split(',');
  while (hops.length && trusted()) {
    const hop = clean(hops.pop());
    if (!isIP(hop)) break;
    address = hop;
  }
  return address;
}

// Each network an address belongs to, narrowest first, with its share of the allowance.
// One home or server usually has a whole IPv6 /64, so that counts as one. Many can get a /48 for free.
export function networksOf(address) {
  if (isIP(address) === 4) return [[address, 1], [`${address.replace(/\.\d+$/, '')}.0/24`, BLOCK_V4]];
  if (isIP(address) !== 6) return [[address, 1]];
  const [head, tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split('::').map((s) => (s ? s.split(':') : []));
  const groups = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  const block = (n) => `${groups.slice(0, n).join(':')}::/${n * 16}`;
  return [[block(4), 1], [block(3), BLOCKS_V6[0]], [block(2), BLOCKS_V6[1]]];
}

// Counts the bytes of replies that are still being sent. A visitor who asks and never reads makes us keep them in memory.
// hold() returns a function that gives the bytes back, or the reason it said no: 'network' or 'station'.
// The fuller the station, the less each network may hold, so a few of them can't take all of it.
// share is how many visitors one address stands for.
export function createHolds(networkMax, stationMax, share = 1) {
  const held = new Map(); // network -> bytes
  let all = 0;
  return function hold(address, bytes) {
    const networks = networksOf(address);
    const over = (max) => networks.some(([network, block]) => (held.get(network) ?? 0) + bytes > max * share * block);
    if (over(networkMax)) return 'network';
    if (all + bytes > stationMax || over((stationMax - all) * FAIR)) return 'station';
    const add = (n) => {
      all += n;
      for (const [network] of networks) {
        const left = (held.get(network) ?? 0) + n;
        if (left) held.set(network, left);
        else held.delete(network);
      }
    };
    add(bytes);
    return () => add(-bytes);
  };
}

// Each rule is { name, max, window }: up to max at once, refilling evenly over window milliseconds.
// A rule with watch: true is counted but doesn't refuse.
export function createLimits(now = Date.now) {
  // rule -> network -> when its allowance is full again. Rules are kept apart so a flood of cheap
  // requests can't push out the counts for sending.
  const counts = new Map();
  let swept = 0;
  return function take(address, rules, cost = 1) {
    const time = now();
    if (time - swept > 60_000) {
      swept = time;
      for (const fullAt of counts.values()) for (const [network, at] of fullAt) if (at <= time) fullAt.delete(network);
    }
    const updates = [];
    for (const { name, max, window, watch } of rules) {
      if (!counts.has(name)) counts.set(name, new Map());
      const fullAt = counts.get(name);
      for (const [network, block] of networksOf(address)) {
        const at = Math.max(fullAt.get(network) ?? 0, time) + (cost * window) / (max * block);
        if (!watch && at > time + window) return false; // a refused request uses nothing up
        updates.push([fullAt, network, Math.min(at, time + window)]);
      }
    }
    for (const [fullAt, network, at] of updates) {
      fullAt.delete(network); // so the oldest entry stays first
      fullAt.set(network, at);
      if (fullAt.size > ENTRIES_MAX) fullAt.delete(fullAt.keys().next().value);
    }
    return true;
  };
}
