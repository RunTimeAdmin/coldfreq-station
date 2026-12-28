import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fits, openNote, readPuzzle, report, sealNote, solutions } from '../src/puzzle.js';
import { gamesFile, readGames } from '../src/games.js';
import { puzzleFor } from '../server.js';
import { effort } from '../tools/effort.mjs';

const file = readGames('puzzles.json');
const notes = readFileSync(gamesFile('notes.txt'), 'utf8').split(/\r?\n/).filter(Boolean);

test('effort counts the tries a lock takes on top of crossing digits off', () => {
  // Nothing right, then the other five digits in an order the clues spell out.
  assert.equal(effort([['01234', 0, 0], ['56789', 5, 0]]), 0);
  assert.equal(effort([['01234', 0, 0], ['56789', 3, 2], ['65789', 5, 0]]), 0);
  assert.ok(effort([['01234', 0, 0], ['56789', 0, 5]]) > 5);
  const easy = [['61203', 0, 0], ['28049', 0, 3], ['57816', 0, 3], ['93567', 1, 2], ['27981', 0, 3], ['13705', 1, 1]];
  const hard = [['09723', 1, 1], ['89346', 2, 1], ['24503', 1, 1], ['30429', 1, 1]];
  assert.deepEqual([solutions(easy).length, solutions(hard).length], [1, 1]);
  assert.equal(effort(easy), 0);
  assert.ok(effort(hard) >= 30);
});

test('a report counts digits in place and digits misplaced', () => {
  assert.deepEqual(report('12345', '12345'), [5, 0]);
  assert.deepEqual(report('12345', '54321'), [1, 4]);
  assert.deepEqual(report('12345', '16207'), [1, 1]);
  assert.deepEqual(report('12345', '67890'), [0, 0]);
  assert.equal(fits('11234', []), false, 'no digit repeats');
});

test('every lock has one answer, needs all its clues and opens to its note', () => {
  file.puzzles.forEach((p, i) => {
    assert.ok(readPuzzle({ n: i + 1, ...p }), `lock ${i + 1}`);
    const answers = solutions(p.clues);
    assert.equal(answers.length, 1, `lock ${i + 1}`);
    assert.equal(openNote(answers[0], p), notes[i]);
    assert.equal(openNote('01234', p), answers[0] === '01234' ? notes[i] : null);
    p.clues.forEach((_, k) => assert.ok(solutions(p.clues.filter((_, j) => j !== k)).length > 1, `lock ${i + 1} clue ${k + 1}`));
  });
});

test('the station only gives out the lock of the day, once approved', () => {
  const lock = (ok) => ({ clues: [['12345', 0, 1]], box: sealNote('67891', [['12345', 0, 1]], 'hi'), ok });
  const all = { start: '2027-01-10', puzzles: [lock(true), lock(false), lock(true)] };
  const n = (time, more) => JSON.parse(puzzleFor(all, Date.parse(time), more) ?? 'null')?.n ?? null;
  assert.equal(n('2027-01-09T23:59:59Z'), null);
  assert.equal(n('2027-01-10T00:00:00Z'), 1);
  assert.equal(n('2027-01-10T23:59:59Z', { ask: '3' }), 1, 'asking for tomorrow gets today');
  assert.equal(n('2027-01-11T12:00:00Z'), null, 'not approved');
  assert.equal(n('2027-01-12T12:00:00Z'), 3);
  assert.equal(n('2027-01-13T00:00:00Z'), null);
  assert.equal(puzzleFor({ ...all, start: null }, Date.now()), null);
  assert.deepEqual(['2', null, '4', '0', 'length', '1.5', '-1'].map((ask) => n('2027-01-01', { review: true, ask })), [2, 1, null, null, null, null, null]);
});

test('a damaged or hostile lock is refused', () => {
  const good = { n: 1, clues: [['12345', 0, 1]], box: '00'.repeat(20) };
  assert.deepEqual(readPuzzle({ ...good, of: 'Your key has expired', ok: 'x', more: 1 }), good, 'only the parts we know');
  assert.deepEqual(readPuzzle({ ...good, of: 3, ok: true }), { ...good, of: 3, ok: true });
  for (const bad of [null, 'x', [], { ...good, n: '1' }, { ...good, n: 0 }, { ...good, box: 'zz'.repeat(20) }, { ...good, box: '00'.repeat(9999) }, { ...good, clues: [] },
    { ...good, clues: [['1234', 0, 1]] }, { ...good, clues: [['12344', 0, 1]] }, { ...good, clues: [['12345', 0, '<b>']] }, { ...good, clues: Array(11).fill(['12345', 0, 1]) }]) assert.equal(readPuzzle(bad), null);
});
