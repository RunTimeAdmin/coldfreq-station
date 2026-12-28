// Writes puzzles/exercises.json. Edit the exercises here, then run this. One airs a week, from the locks' start date.
import { writeFileSync } from 'node:fs';
import { clearKeyOf, sealStage } from '../src/exercise.js';

const sample = {
  id: 'EX-00',
  title: 'SAMPLE DRILL',
  brief: 'A sample to replace with your own. Three questions, and each answer opens the next.',
  stages: [
    {
      title: 'Morse Check',
      prompt: 'Three short, three long, three short. Enter the 3 letters every radio operator knows.',
      hint: '... --- ...',
      box: sealStage('EX-00', 0, 'SOS', 'AUTHENTICATED. SOS confirmed. Next: the clock.'),
    },
    {
      title: 'Slot Clock',
      prompt: 'The station broadcasts every 30 seconds. How many times is that in one hour? Enter the 3-digit number.',
      hint: '60 MINUTES x 2',
      box: sealStage('EX-00', 1, '120', 'AUTHENTICATED. 120 broadcasts an hour. Final stage: the alphabet.'),
    },
    {
      title: 'Spelling Alphabet',
      prompt: 'Read the first letter of each word and enter the 5-letter answer.',
      hint: 'ROMEO · ALPHA · DELTA · INDIA · OSCAR',
      box: sealStage('EX-00', 2, 'RADIO', 'DISPATCH CLEARED // Sample drill finished. Log a disposable handle below to try the roster.'),
    },
  ],
  clearKey: clearKeyOf('EX-00', 'RADIO'),
};

const exercises = [sample];
writeFileSync(new URL('../puzzles/exercises.json', import.meta.url), JSON.stringify({ exercises }, null, 2));
console.log(`Generated puzzles/exercises.json (${exercises.length})`);
