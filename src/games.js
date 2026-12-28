import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// The folder with puzzles.json, exercises.json and notes.txt. GAMES points at another one, so your own can live outside this repository.
export const gamesFile = (name) => new URL(name, process.env.GAMES ? pathToFileURL(`${resolve(process.env.GAMES)}/`) : new URL('../puzzles/', import.meta.url));
export const readGames = (name) => JSON.parse(readFileSync(gamesFile(name), 'utf8'));
