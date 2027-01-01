import test from 'node:test';
import assert from 'node:assert/strict';
import { setVoice, startRadio, stopRadio } from '../src/audio.js';

// An iPhone only lets a page start sound while a tap is being handled, and silent mode mutes it unless the page asks for playback.
test('sound starts from the tap itself, and plays in silent mode', async () => {
  let tapping = false, closed = 0;
  const param = { value: 0, setTargetAtTime() {} };
  class Node { constructor() { this.gain = this.frequency = param; } connect(to) { return to; } start() {} }
  class Context {
    state = 'suspended'; currentTime = 0; sampleRate = 10;
    resume() { if (tapping) this.state = 'running'; return this.state === 'running' ? Promise.resolve() : new Promise(() => {}); }
    decodeAudioData() { return Promise.resolve({}); }
    createGain() { return new Node(); }
    createAnalyser() { return new Node(); }
    createBuffer() { return { getChannelData: () => [] }; }
    close() { closed++; return Promise.resolve(); }
  }
  for (const name of ['BiquadFilterNode', 'GainNode', 'OscillatorNode', 'AudioBufferSourceNode']) globalThis[name] = Node;
  globalThis.AudioContext = Context;
  globalThis.fetch = async () => { await new Promise((r) => setTimeout(r, 5)); return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) }; };
  const audioSession = { type: 'auto' };
  Object.defineProperty(globalThis, 'navigator', { value: { audioSession }, configurable: true });

  // A voice that doesn't load must not leave its sound open. Browsers only allow a few.
  const load = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false });
  await assert.rejects(startRadio(), /voice missing/);
  assert.deepEqual([closed, audioSession.type], [1, 'auto']);
  globalThis.fetch = load;

  tapping = true;
  const started = startRadio();
  tapping = false;
  assert.equal(await Promise.race([started, new Promise((r) => setTimeout(r, 500, 'still silent'))]), true);
  assert.equal(audioSession.type, 'playback');
  const fetched = [];
  const get = globalThis.fetch;
  globalThis.fetch = (url) => { fetched.push(url); return get(url); };
  await setVoice('chip');
  assert.ok(fetched.length === 14 && fetched.every((url) => url.startsWith('/voice/chip/')), 'only the new voice');
  await setVoice('');
  assert.equal(fetched.length, 14, 'a voice already downloaded is kept');
  stopRadio();
  assert.equal(audioSession.type, 'auto', 'other apps get their sound back');
});
