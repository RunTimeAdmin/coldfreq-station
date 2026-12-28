// Makes and approves the daily locks in puzzles/puzzles.json. Nothing airs until it's approved and there's a start date.
//   node tools/puzzles.mjs make              a new lock for each line of puzzles/notes.txt that doesn't have one yet
//   node tools/puzzles.mjs redo 3 7          new codes for these, which then need approving again
//   node tools/puzzles.mjs approve 1 2 3     after solving them at http://localhost:5195
//   node tools/puzzles.mjs start 2027-01-15  lock 1 goes up at 00:00 UTC that day, then one a day
// With a start date set, make and redo give Saturdays and Sundays harder locks. Redo them if you move the date.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { gamesFile } from '../src/games.js';
import { fits, report, sealNote, solutions } from '../src/puzzle.js';
import { effort } from './effort.mjs';

const FILE = gamesFile('puzzles.json');
const notes = readFileSync(gamesFile('notes.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
const data = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : { start: null, puzzles: [] };

const newCode = () => {
  const digits = [...'0123456789'];
  return Array.from({ length: 5 }, () => digits.splice(randomInt(digits.length), 1)[0]).join('');
};
const ALL = solutions([]);

// The first two days start gently, whatever day it is. After that weekends are hard, and the rest take turns with 6, 5 and 4 clues.
const hard = (i) => i > 1 && data.start !== null && [0, 6].includes(new Date(Date.parse(data.start) + i * 86400_000).getUTCDay());
const level = (i) => (i < 2 ? 6 : hard(i) ? 4 : [6, 5, 4][(i - 2) % 3]);
// The number of clues says little about how hard a lock is, so effort() has to agree too.
const fair = (i, tries) => (hard(i) ? tries >= 30 && tries <= 70 : tries <= 20);

function make(i) {
  const size = level(i);
  for (;;) {
    const code = newCode();
    const clues = [];
    let left = ALL;
    for (let tries = 0; clues.length < size && tries < 500; tries++) {
      const guess = newCode();
      const [place, misplaced] = report(guess, code);
      // A near miss gives it away. Easy locks have one code with nothing right, which is a kind place to start.
      if (place > 2 || place + misplaced > 3) continue;
      if (size === 6 ? clues.length === 0 && place + misplaced > 0 : place + misplaced === 0) continue;
      const rest = left.filter((x) => fits(x, [[guess, place, misplaced]]));
      // Few last clues leave one answer, so it's quicker to try more of them than to start over.
      if (clues.length === size - 1 ? rest.length > 1 : rest.length === 1) continue;
      clues.push([guess, place, misplaced]);
      left = rest;
    }
    // One answer, the right number of clues, and every clue needed.
    if (left.length !== 1 || clues.length !== size) continue;
    if (!fair(i, effort(clues))) continue;
    if (clues.some((_, k) => solutionsWithout(clues, k) === 1)) continue;
    return { clues, box: sealNote(code, clues, notes[i]), ok: false };
  }
}
const solutionsWithout = (clues, k) => { const rest = clues.filter((_, i) => i !== k); return ALL.filter((x) => fits(x, rest)).length; };

// Date.parse takes 30 February and gives 2 March.
const realDate = (text) => { const time = Date.parse(text); return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === text; };

const [job, ...args] = process.argv.slice(2);
const picked = args.map(Number);
const known = picked.length && picked.every((n) => Number.isInteger(n) && data.puzzles[n - 1]);
if (job === 'make') for (let i = data.puzzles.length; i < notes.length; i++) data.puzzles.push(make(i));
else if (job === 'redo' && known) for (const n of picked) data.puzzles[n - 1] = make(n - 1);
else if (job === 'approve' && known) for (const n of picked) data.puzzles[n - 1].ok = true;
else if (job === 'start' && realDate(args[0])) data.start = args[0];
else throw new Error('usage: puzzles.mjs make | redo N... | approve N... | start YYYY-MM-DD');
writeFileSync(FILE, `{\n  "start": ${JSON.stringify(data.start)},\n  "puzzles": [\n${data.puzzles.map((p) => `    ${JSON.stringify(p)}`).join(',\n')}\n  ]\n}\n`);
console.log(`${data.puzzles.length} locks, ${data.puzzles.filter((p) => p.ok).length} approved, start: ${data.start ?? 'not set'}`);
