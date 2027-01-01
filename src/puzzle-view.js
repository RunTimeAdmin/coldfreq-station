// The daily lock on the page. It never touches the visitor's key or messages.
import { RINGS, fits, openNote, readPuzzle, repeats } from './puzzle.js';
import { lock3d, ringAt } from './lock3d.js';
import { moveFocus } from './focus.js';
import { markLockSolved, updateServiceRecord } from './exercise-view.js';
import { daily } from './daily.js';

const $ = (id) => document.getElementById(id);
const DRAG = 0.55; // of a ring's width, for one number
const wrap = (n) => ((n % 10) + 10) % 10;

// load(n) asks the station for a lock. now() is the station's time in milliseconds.
export function startPuzzle({ load, store, now, address }) {
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let puzzle = null;
  let saved = null;      // { n, tries, last, code, secs } from this browser, where code means it's open
  let startedAt = 0;     // when the user started working on the current lock
  let touched = false;   // don't swap the lock while someone is on it
  let view = null;
  let drawn = false;
  let hot = -1;
  const goal = Array(RINGS).fill(0); // counts up and down past 9 and 0, so a ring turns the short way
  const at = Array(RINGS).fill(0);   // where each ring is drawn
  let open = 0, shake = 0, last = 0, moving = false;
  let foleyCtx = null;
  const eliminated = new Set();

  function foley() {
    if (!foleyCtx && typeof AudioContext !== 'undefined') {
      try { foleyCtx = new AudioContext(); } catch { return null; }
    }
    if (foleyCtx && foleyCtx.state !== 'running') foleyCtx.resume().catch(() => {});
    return foleyCtx;
  }

  function playClick() {
    const c = foley();
    if (!c) return;
    const t = c.currentTime;
    const osc = new OscillatorNode(c, { type: 'triangle', frequency: 1350 });
    const g = new GainNode(c, { gain: 0.0001 });
    g.gain.setValueAtTime(0.06, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.022);
    osc.connect(g).connect(c.destination);
    osc.start(t);
    osc.stop(t + 0.025);
  }

  function playClunk() {
    const c = foley();
    if (!c) return;
    const t = c.currentTime;
    const osc = new OscillatorNode(c, { type: 'sawtooth', frequency: 145 });
    osc.frequency.exponentialRampToValueAtTime(58, t + 0.14);
    const lp = new BiquadFilterNode(c, { type: 'lowpass', frequency: 340 });
    const g = new GainNode(c, { gain: 0.12 });
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    osc.connect(lp).connect(g).connect(c.destination);
    osc.start(t);
    osc.stop(t + 0.17);
  }

  function playUnlock() {
    const c = foley();
    if (!c) return;
    const t = c.currentTime;
    [523.25, 659.25, 783.99].forEach((freq, idx) => {
      const osc = new OscillatorNode(c, { type: 'triangle', frequency: freq });
      const g = new GainNode(c, { gain: 0.0001 });
      const at = t + idx * 0.075;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(0.11, at + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.35);
      osc.connect(g).connect(c.destination);
      osc.start(at);
      osc.stop(at + 0.38);
    });
  }

  function syncScratch() {
    $('clues')?.querySelectorAll('li .mono i').forEach((el) => {
      el.classList.toggle('elim', eliminated.has(el.textContent));
    });
  }

  if ($('scratchpad')) {
    $('scratchpad').replaceChildren(...Array.from({ length: 10 }, (_, d) => {
      const ch = String(d);
      const btn = Object.assign(document.createElement('button'), { type: 'button', textContent: ch });
      btn.setAttribute('aria-pressed', 'false');
      btn.onclick = () => {
        if (eliminated.has(ch)) eliminated.delete(ch);
        else eliminated.add(ch);
        btn.setAttribute('aria-pressed', String(eliminated.has(ch)));
        playClick();
        syncScratch();
      };
      return btn;
    }));
  }

  const say = (text) => { $('lock-note').textContent = text; };
  const code = () => goal.map((x) => wrap(x)).join('');

  const rings = goal.map((_, i) => {
    const ring = document.createElement('div');
    const { left, width } = ringAt(i);
    ring.className = 'ring mono';
    ring.style.left = `${left * 100}%`;
    ring.style.width = `${width * 100}%`;
    ring.tabIndex = 0;
    for (const [name, value] of Object.entries({ role: 'spinbutton', 'aria-label': `Ring ${i + 1}`, 'aria-valuemin': 0, 'aria-valuemax': 9 })) ring.setAttribute(name, value);
    let drag = null;
    ring.onpointerdown = (e) => {
      if (saved.code || e.button) return;
      ring.setPointerCapture(e.pointerId);
      drag = { y: e.clientY, from: goal[i], moved: false };
      hot = i;
      wake();
    };
    ring.onpointermove = (e) => {
      if (!drag) { if (e.pointerType === 'mouse' && hot !== i && !saved.code) { hot = i; wake(); } return; }
      const up = drag.y - e.clientY;
      if (Math.abs(up) > 5) drag.moved = true;
      if (drag.moved) { at[i] = drag.from + up / (ring.clientWidth * DRAG); set(i, Math.round(at[i]), true); }
    };
    ring.onpointerup = (e) => {
      if (!drag) return;
      // A tap brings the number above or below to the front.
      const box = ring.getBoundingClientRect();
      const y = (e.clientY - box.top) / box.height;
      // Screen readers tap the middle, which goes up one.
      if (!drag.moved) set(i, goal[i] + (y > 0.38 ? 1 : -1));
      drag = null;
      wake();
    };
    ring.onpointercancel = () => { drag = null; wake(); };
    ring.onpointerleave = () => { if (!drag) { hot = document.activeElement === ring ? i : -1; wake(); } };
    ring.onfocus = () => { hot = i; wake(); };
    ring.onblur = () => { hot = -1; wake(); };
    ring.onkeydown = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const next = { ArrowUp: goal[i] + 1, ArrowDown: goal[i] - 1, Home: goal[i] - wrap(goal[i]), End: goal[i] - wrap(goal[i]) + 9 }[e.key];
      if (next !== undefined) set(i, next);
      else if (/^\d$/.test(e.key)) { set(i, near(goal[i], Number(e.key))); rings[i + 1]?.focus(); }
      else if (e.key === 'ArrowLeft') rings[i - 1]?.focus();
      else if (e.key === 'ArrowRight') rings[i + 1]?.focus();
      else if (e.key === 'Enter') $('lock-form').requestSubmit();
      else return;
      e.preventDefault();
    };
    ring.isDragged = () => drag?.moved;
    return ring;
  });
  $('rings').replaceChildren(...rings);

  const near = (from, digit) => { const up = wrap(digit - from); return from + (up > 5 ? up - 10 : up); };

  const fmtTime = (secs) => `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;
  function recordStreak(n) {
    const prev = store.get('streak');
    if (prev?.lastN === n) return prev;
    const current = prev?.lastN === n - 1 ? prev.current + 1 : 1;
    const best = Math.max(current, prev?.best ?? 0);
    const next = { lastN: n, current, best };
    try { store.set('streak', next); } catch { /* storage full */ }
    return next;
  }

  function set(i, value, dragging) {
    if (saved.code) return;
    if (!touched) startedAt = Date.now();
    touched = true;
    const changed = wrap(goal[i]) !== wrap(value);
    goal[i] = value;
    label(i);
    if (changed) playClick();
    if (!dragging) wake();
    else draw();
  }
  function label(i) {
    rings[i].setAttribute('aria-valuenow', wrap(goal[i]));
    rings[i].textContent = wrap(goal[i]);
  }

  function draw() {
    $('lock').style.transform = shake ? `translateX(${Math.sin(shake * 40) * shake * 9}px)` : '';
    view?.draw({ turn: at.map(wrap), open: open * open * (3 - 2 * open), hot: saved?.code ? -1 : hot });
  }
  // Draws only while something is moving.
  function wake() {
    if (!moving) { moving = true; last = performance.now(); requestAnimationFrame(step); }
  }
  function step(time) {
    const dt = Math.min(Math.max(time - last, 0) / 1000, 0.05);
    last = time;
    let busy = false;
    const ease = still.matches ? 1 : 1 - Math.exp(-dt * 16);
    for (let i = 0; i < RINGS; i++) {
      if (rings[i].isDragged()) continue;
      at[i] += (goal[i] - at[i]) * ease;
      if (Math.abs(goal[i] - at[i]) < 0.002) at[i] = goal[i];
      else busy = true;
    }
    const wide = saved?.code ? 1 : 0;
    // The rings finish turning before the cap slides out.
    if (!busy && open !== wide) open = still.matches ? wide : wide ? Math.min(1, open + dt * 1.4) : 0;
    shake = still.matches ? 0 : Math.max(0, shake - dt * 2.2);
    draw();
    if (busy || open !== wide || shake) requestAnimationFrame(step);
    else moving = false;
  }

  function showNote() {
    const note = openNote(saved.code, puzzle);
    const { tries, secs } = saved;
    const streak = recordStreak(puzzle.n);
    markLockSolved(store, puzzle.n);
    $('lock-prize').hidden = false;
    $('lock-words').textContent = note;
    if ($('lock-meta')) {
      const parts = [`TRY ${tries}`];
      if (Number.isFinite(secs)) parts.push(fmtTime(secs));
      parts.push(`STREAK ${streak.current}`);
      $('lock-meta').textContent = parts.join(' · ');
    }
    $('lock-form').hidden = true;
    say(`Open on try ${tries}.`);
    for (const ring of rings) ring.setAttribute('aria-disabled', 'true');
    [...saved.code].forEach((digit, i) => { goal[i] = near(goal[i], Number(digit)); label(i); });
    wake();
  }

  $('lock-form').onsubmit = (e) => {
    e.preventDefault();
    if (saved.code) return;
    const tried = code();
    if (repeats(tried)) return say('No digit repeats, so that can\'t be it.');
    if (tried === saved.last) return say('You just tried that one.');
    saved.tries++;
    saved.last = tried;
    const right = fits(tried, puzzle.clues) && openNote(tried, puzzle) !== null;
    if (right) {
      saved.code = tried;
      saved.secs = startedAt ? Math.max(1, Math.round((Date.now() - startedAt) / 1000)) : 1;
    }
    try { store.set('puzzle', saved); } catch { /* storage is full, so a reload starts this lock again */ }
    if (right) { playUnlock(); showNote(); $('lock-words').focus(); return; } // the rings slide away from their outlines
    const tries = `${saved.tries} ${saved.tries === 1 ? 'try' : 'tries'} so far.`;
    say(`Still locked. That code doesn't fit what the clues say. ${tries}`);
    playClunk();
    shake = 1;
    wake();
  };

  const shareCard = () => {
    const streak = store.get('streak')?.current ?? 1;
    const stats = [`Open on try ${saved.tries}`];
    if (Number.isFinite(saved.secs)) stats.push(fmtTime(saved.secs));
    if (streak > 1) stats.push(`${streak}-day streak`);
    return `COLDFREQ · LOCK #${puzzle.n}\n● ● ● ● ●  ${stats.join(' · ')}\n${address}`;
  };
  // Filled in as it's pressed, so nothing goes to X before that. Other people's stations don't have the button.
  if ($('lock-post')) $('lock-post').onclick = () => { $('lock-post').href = `https://x.com/intent/post?text=${encodeURIComponent(shareCard())}`; };
  $('lock-copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(shareCard());
      say('Share card copied. It doesn\'t give the code away.');
    } catch { say('This browser didn\'t allow copying.'); }
  };

  // Not before there's a lock to show, since preparing the shader takes a moment.
  function prepare() {
    drawn = true;
    lock3d($('lock-canvas'), () => { view = null; $('lock').classList.add('flat'); })
      .catch(() => null)
      .then((made) => { view = made; $('lock').classList.toggle('flat', !made); wake(); });
  }

  function showPuzzle(next) {
    puzzle = next;
    const streak = store.get('streak');
    if (!puzzle.of && streak?.current && streak.lastN < puzzle.n - 1) { // missed a day
      try { store.set('streak', { ...streak, current: 0 }); } catch { /* storage full */ }
      updateServiceRecord(store);
    }
    if (!drawn) prepare();
    $('lock-new').hidden = true;
    const old = store.get('puzzle');
    const same = old?.n === puzzle.n && Number.isSafeInteger(old.tries) && old.tries >= 0;
    saved = { n: puzzle.n, tries: same ? old.tries : 0, last: same ? old.last : null, code: same && openNote(String(old.code), puzzle) !== null ? old.code : null, secs: same && Number.isFinite(old.secs) ? old.secs : undefined };
    startedAt = 0;
    touched = false;
    open = shake = 0;
    $('puzzle').hidden = false;
    $('lock-title').textContent = puzzle.of ? `Lock ${puzzle.n} of ${puzzle.of}` : 'Today\'s lock';
    $('lock-review').hidden = !puzzle.of;
    $('lock-status').textContent = puzzle.ok ? 'Approved' : 'Not approved yet';
    $('lock-prize').hidden = true;
    $('lock-form').hidden = false;
    say('');
    $('clues').replaceChildren(...puzzle.clues.map(([tried, place, misplaced]) => {
      const li = document.createElement('li');
      const words = [place && `${place} in place`, misplaced && `${misplaced} misplaced`].filter(Boolean).join(', ') || 'nothing right';
      const span = Object.assign(document.createElement('span'), { className: 'mono' });
      span.append(...[...tried].map((ch) => Object.assign(document.createElement('i'), { textContent: ch })));
      li.append(span, Object.assign(document.createElement('span'), { textContent: words }));
      return li;
    }));
    eliminated.clear();
    $('scratchpad')?.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', 'false'));
    syncScratch();
    rings.forEach((ring, i) => { ring.removeAttribute('aria-disabled'); goal[i] = 0; label(i); });
    if (saved.code) showNote();
    wake();
  }

  async function ask(n) {
    try {
      const next = readPuzzle(await load(n));
      if (next) showPuzzle(next);
      else if (!n) $('puzzle').hidden = true;
    } catch { /* the button is still there to try again */ }
  }
  $('lock-next').onclick = () => ask((puzzle.n % puzzle.of) + 1);
  $('lock-back').onclick = () => ask(((puzzle.n + puzzle.of - 2) % puzzle.of) + 1);

  $('lock-new').onclick = async () => { await ask(); if ($('lock-new').hidden) moveFocus(rings[0], $('lock-new')); };
  new ResizeObserver(wake).observe($('lock'));

  return daily(now, async () => {
    if (puzzle?.of) return true;
    let next;
    try { next = readPuzzle(await load()); } catch { return false; }
    if (next && next.n === puzzle?.n && !$('puzzle').hidden) return true; // the page was opened seconds after midnight
    if (puzzle && (touched || saved.code)) {
      // Someone is working on this one or reading its note, so let them choose.
      $('lock-title').textContent = 'An earlier lock';
      $('lock-new').hidden = !next;
    } else if (next) showPuzzle(next);
    else $('puzzle').hidden = true;
    return true;
  });
}
