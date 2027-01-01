// When each part of a 30 second broadcast happens, in seconds from the start of the slot.
export const DIGITS_START = 6.5;
export const INTRO_AT = 2.4;
export const MESSAGE_OVER = 26.1;
export const digitTime = (i) => DIGITS_START + i * 0.7 + Math.floor(i / 5) * 0.5;

// The station's own call: a slow tune played twice before each reading. [note in Hz, start, length]
const CALL = [[587.3, 0, .34], [698.5, .38, .34], [659.3, .76, .34], [440, 1.14, .7]];

let ctx, out, voice, analyser, waveBuf;
const banks = {};   // clips by voice, downloaded when first needed
let reader = '';    // folder of the voice in use, where the first one has none
let asked = reader;
let volume = 0.9;
let radioGen = 0;
let queued = []; // everything playing or waiting to play
let tellState = () => {};

// iPhones mute web sound in silent mode unless the page says it's for listening. Only Safari has this setting.
const session = (type) => { if (globalThis.navigator?.audioSession) navigator.audioSession.type = type; };

async function loadVoice(c, name) {
  const names = [...'0123456789', 'break', 'end', 'intro', 'preamble'];
  banks[name] ??= Object.fromEntries(await Promise.all(names.map(async (n) => {
    const res = await fetch(`/voice/${name && `${name}/`}${n}.wav`);
    if (!res.ok) throw new Error('voice missing');
    return [n, await c.decodeAudioData(await res.arrayBuffer())];
  })));
}

// The old voice carries on until the new one has loaded.
export async function setVoice(name) {
  asked = name;
  if (ctx) await loadVoice(ctx, name);
  if (asked === name) reader = name;
}

export async function startRadio() {
  const gen = ++radioGen;
  session('playback');
  if (!ctx) {
    const c = new AudioContext();
    c.resume().catch(() => {}); // now, not after the clips load: iPhones only start sound during the tap
    try {
      for (let name; name !== reader;) await loadVoice(c, name = reader); // again if another was picked meanwhile
    } catch (err) {
      c.close().catch(() => {}); // browsers only allow a few
      if (gen === radioGen) session('auto');
      throw err;
    }
    if (gen !== radioGen) {
      c.close().catch(() => {});
      return false;
    }
    ctx = c;
    ctx.onstatechange = () => { if (ctx === c) tellState(c.state === 'running'); };
    out = ctx.createGain();
    out.gain.value = 0;
    analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    waveBuf = new Uint8Array(analyser.fftSize);
    out.connect(analyser);
    analyser.connect(ctx.destination);
    // Shortwave voice channel: keeps the HF radio character while preserving
    // consonant clarity (2.5-3.6 kHz) and keeping static well below the voice.
    const high = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 260, Q: 0.7 });
    const presence = new BiquadFilterNode(ctx, { type: 'peaking', frequency: 2800, Q: 1.0, gain: 4.5 });
    const low = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 3800, Q: 0.7 });
    const fade = new GainNode(ctx, { gain: 1.05 });
    const drift = new OscillatorNode(ctx, { frequency: 0.13 });
    const depth = new GainNode(ctx, { gain: 0.08 });
    voice = high;
    high.connect(presence).connect(low).connect(fade).connect(out);
    drift.connect(depth).connect(fade.gain);
    drift.start();
    const noise = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1; // sound only, not for keys
    const hiss = new AudioBufferSourceNode(ctx, { buffer: noise, loop: true });
    hiss.connect(new BiquadFilterNode(ctx, { type: 'bandpass', frequency: 1800, Q: 0.7 })).connect(new GainNode(ctx, { gain: 0.011 })).connect(out);
    hiss.start();
  }
  await ctx.resume();
  if (gen !== radioGen) return false;
  out.gain.setTargetAtTime(volume, ctx.currentTime, 0.15);
  return true;
}

// Calls back with whether the sound is playing, each time the browser or the device starts or stops it.
export function onRadioState(callback) { tellState = callback; }

// Browsers may ignore this until the user clicks something.
export function resumeRadio() { ctx?.resume().catch(() => {}); }

export function setVolume(v) {
  volume = Math.max(0, Math.min(1, Number(v) || 0));
  if (out && ctx) out.gain.setTargetAtTime(volume, ctx.currentTime, 0.05);
}

export function readWave() {
  if (!analyser || !ctx) return null;
  analyser.getByteTimeDomainData(waveBuf);
  return waveBuf;
}

export function stopRadio() {
  radioGen++;
  session('auto');
  if (!ctx) return;
  const old = ctx;
  ctx = null;
  analyser = null;
  out.gain.setTargetAtTime(0, old.currentTime, 0.08);
  setTimeout(() => old.close().catch(() => {}), 500);
}

// ---- the sound for a freq that opened: F in Morse code, dot dot dash dot

const MORSE_F = [[0, 1], [2, 1], [4, 3], [8, 1]]; // start and length, in dots
const DOT = 0.08;
let bell; // apart from the radio, which may be off
let ringing = false;

// Phones only let a page make sound later if it starts during a tap.
export function readyChime() {
  if (bell || typeof AudioContext === 'undefined') return;
  bell = new AudioContext();
  bell.resume().then(() => { if (!ringing) return bell.suspend(); }).catch(() => {});
}

// Made here and never downloaded. A request at this moment would tell the station which broadcast was ours.
export async function chime() {
  if (!bell || ringing) return;
  ringing = true;
  try { await bell.resume(); } catch (err) { ringing = false; throw err; }
  const from = bell.currentTime + 0.05;
  let tone;
  for (const [start, length] of MORSE_F) {
    const at = from + start * DOT, end = at + length * DOT;
    tone = new OscillatorNode(bell, { frequency: 700 });
    const env = new GainNode(bell, { gain: 0 });
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(0.25, at + 0.008); // soft edges, or it clicks
    env.gain.setValueAtTime(0.25, end - 0.008);
    env.gain.linearRampToValueAtTime(0, end);
    tone.connect(env).connect(bell.destination);
    tone.start(at);
    tone.stop(end);
  }
  tone.onended = () => { ringing = false; bell.suspend().catch(() => {}); };
}

// Queue the rest of this slot, starting from how far into it we already are.
// The intro takes the place of the second round of the call and the preamble.
export function playSlot(groups, elapsed, intro) {
  if (!ctx) return;
  for (const node of queued) node.stop(); // left over if the sound was paused for a while
  queued = [];
  const base = ctx.currentTime - elapsed;
  const say = (name, at) => {
    if (at < elapsed) return;
    const src = new AudioBufferSourceNode(ctx, { buffer: banks[reader][name] });
    src.connect(voice);
    src.start(base + at);
    queued.push(src);
  };
  for (const [frequency, at, length] of CALL) {
    const t = base + 0.4 + at;
    if (t < ctx.currentTime) continue;
    const tone = new OscillatorNode(ctx, { type: 'triangle', frequency });
    const env = new GainNode(ctx, { gain: 0 });
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.28, t + 0.03);
    env.gain.exponentialRampToValueAtTime(0.001, t + length);
    tone.connect(env).connect(voice);
    tone.start(t);
    tone.stop(t + length);
    queued.push(tone);
  }
  if (intro) {
    say('intro', INTRO_AT);
    say('break', 5.65);
  } else {
    say('preamble', 2.55);
    say('break', 5.35);
  }
  [...groups.join('')].forEach((d, i) => say(d, digitTime(i)));
  say('end', MESSAGE_OVER);
}
