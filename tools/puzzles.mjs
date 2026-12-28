// Makes and approves the daily locks in puzzles/puzzles.json. Nothing airs until it's approved and there's a start date.
//   node tools/puzzles.mjs make              a new lock for each line of puzzles/notes.txt that doesn't have one yet
//   node tools/puzzles.mjs redo 3 7          new codes for these, which then need approving again
//   node tools/puzzles.mjs approve 1 2 3     after solving them at http://localhost:5195
//   node tools/puzzles.mjs start 2027-01-15  lock 1 goes up at 00:00 UTC that day, then one a day
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { fits, report, sealNote, solutions } from '../src/puzzle.js';

const FILE = new URL('../puzzles/puzzles.json', import.meta.url);
const notes = readFileSync(new URL('../puzzles/notes.txt', import.meta.url), 'utf8').split(/\r?\n/).filter(Boolean);
const data = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : { start: null, puzzles: [] };

const newCode = () => {
  const digits = [...'0123456789'];
  return Array.from({ length: 5 }, () => digits.splice(randomInt(digits.length), 1)[0]).join('');
};
const ALL = solutions([]);

// Fewer clues make a harder lock. The first two days start gently, then it goes easy, medium, hard.
const level = (i) => (i < 2 ? 6 : [6, 5, 4][(i - 2) % 3]);

function make(i) {
  const size = level(i);
  for (;;) {
    const code = newCode();
    const clues = [];
    let left = ALL;
    while (clues.length < size) {
      const guess = newCode();
      const [place, misplaced] = report(guess, code);
      // A near miss gives it away. Easy locks have one code with nothing right, which is a kind place to start.
      if (place > 2 || place + misplaced > 3) continue;
      if (size === 6 ? clues.length === 0 && place + misplaced > 0 : place + misplaced === 0) continue;
      clues.push([guess, place, misplaced]);
      left = left.filter((x) => fits(x, [clues.at(-1)]));
      if (left.length === 1) break;
    }
    // One answer, the right number of clues, and every clue needed.
    if (left.length !== 1 || clues.length !== size) continue;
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
