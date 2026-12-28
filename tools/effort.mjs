// How hard a lock is for a person: how many "what if this digit went there" tries it takes, on top of plain elimination.
import { RINGS } from '../src/puzzle.js';

const OUT = 1 << RINGS; // "this digit isn't in the code"
const ANY = OUT * 2 - 1;
const single = (mask) => (mask & (mask - 1)) === 0;

// What one clue still allows, looking at nothing but that clue and what's known so far.
function readClue(can, [guess, place, misplaced]) {
  const digits = [...guess].map(Number);
  const seen = Array(RINGS).fill(0);
  const picked = [];
  const walk = (i, used, p, m) => {
    if (p > place || m > misplaced) return;
    if (i === RINGS) {
      if (p === place && m === misplaced) picked.forEach((bit, k) => { seen[k] |= bit; });
      return;
    }
    for (let bit = 1; bit <= OUT; bit <<= 1) {
      if (!(can[digits[i]] & bit) || (bit !== OUT && used & bit)) continue;
      picked[i] = bit;
      walk(i + 1, bit === OUT ? used : used | bit, p + (bit === 1 << i), m + (bit !== OUT && bit !== 1 << i));
    }
  };
  walk(0, 0, 0, 0);
  digits.forEach((d, i) => { can[d] = seen[i]; });
}

// Crosses off until nothing changes. False when it can't work.
function eliminate(can, clues) {
  for (let before = ''; before !== can.join();) {
    before = can.join();
    for (const clue of clues) readClue(can, clue);
    can.forEach((mask, d) => { if (mask !== OUT && single(mask)) can.forEach((_, e) => { if (e !== d) can[e] &= ~mask; }); });
    for (let ring = 0; ring < RINGS; ring++) {
      const fit = can.flatMap((mask, d) => (mask & (1 << ring) ? [d] : []));
      if (!fit.length) return false;
      if (fit.length === 1) can[fit[0]] &= 1 << ring;
    }
    const sure = can.filter((mask) => !(mask & OUT)).length;
    const maybe = can.filter((mask) => mask & ~OUT).length;
    if (can.includes(0) || sure > RINGS || maybe < RINGS) return false;
    if (sure === RINGS) can.forEach((mask, d) => { if (mask & OUT) can[d] = OUT; });
    if (maybe === RINGS) can.forEach((mask, d) => { if (mask & ~OUT) can[d] &= ~OUT; });
  }
  return true;
}

export function effort(clues, can = Array(10).fill(ANY)) {
  if (!eliminate(can, clues)) return 0;
  const open = can.flatMap((mask, d) => (single(mask) ? [] : [d]));
  if (!open.length) return 0;
  // Goes for the digit with the fewest places left, as most people would.
  const size = (d) => can[d].toString(2).replaceAll('0', '').length;
  const pick = open.reduce((a, b) => (size(b) < size(a) ? b : a));
  let tries = 0;
  for (let bit = 1; bit <= OUT; bit <<= 1) if (can[pick] & bit) tries += 1 + effort(clues, can.map((mask, d) => (d === pick ? bit : mask)));
  return tries;
}
