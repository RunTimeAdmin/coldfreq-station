import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clearKeyOf, computeRank, openStage, rosterProof, sealStage, validHandle } from '../src/exercise.js';

test('exercise stage opens only with the normalized answer', () => {
  const box = sealStage('EX-07', 0, 'RED FOX', 'Stage 1 cleared.');
  assert.equal(openStage('EX-07', 0, 'redfox', box), 'Stage 1 cleared.');
  assert.equal(openStage('EX-07', 0, 'RED FOX!', box), 'Stage 1 cleared.');
  assert.equal(openStage('EX-07', 0, 'WRONG', box), null);
  assert.equal(openStage('EX-07', 1, 'RED FOX', box), null);
});

test('roster proof binds handle and final answer without exposing plaintext', () => {
  const key = clearKeyOf('EX-07', 'BIRCH');
  const p1 = rosterProof(key, 'Eagle-7');
  const p2 = rosterProof(key, 'eagle-7');
  const p3 = rosterProof(key, 'Hawk-2');
  assert.equal(p1, p2);
  assert.notEqual(p1, p3);
  assert.equal(validHandle('Eagle-7'), true);
  assert.equal(validHandle('<script>'), false);
  assert.equal(validHandle('a'), false);
});

test('service record rank progresses with locks, exercises, and streaks', () => {
  assert.equal(computeRank({ locks: 0, exercises: 0 }).title, 'AIRMAN');
  assert.equal(computeRank({ locks: 1, exercises: 0 }).title, 'SERGEANT');
  assert.equal(computeRank({ locks: 0, exercises: 1 }).title, 'TECH SGT');
  assert.equal(computeRank({ locks: 3, exercises: 1 }).title, 'FLIGHT OFFICER');
  assert.equal(computeRank({ locks: 4, exercises: 2 }).title, 'COMMAND POST');
});

test('bundled exercises.json is well-formed', () => {
  const data = JSON.parse(readFileSync(new URL('../puzzles/exercises.json', import.meta.url)));
  assert.ok(Array.isArray(data.exercises) && data.exercises.length >= 1);
  for (const ex of data.exercises) {
    assert.ok(ex.id && ex.title && ex.clearKey && Array.isArray(ex.stages) && ex.stages.length === 3);
    for (const st of ex.stages) assert.ok(st.title && st.prompt && st.box);
  }
});
