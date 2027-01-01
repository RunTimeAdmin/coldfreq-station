// Weekly Command Exercise UI + local Service Record rank badge + Public Roster.
import { moveFocus } from './focus.js';
import { cleanHandle, clearKeyOf, computeRank, openStage, rosterProof, validHandle } from './exercise.js';
import { daily } from './daily.js';

const $ = (id) => document.getElementById(id);

export function updateServiceRecord(store) {
  const rec = store.get('record') ?? { locks: [], exercises: [] };
  const streak = store.get('streak') ?? { current: 0, best: 0 };
  const locks = Array.isArray(rec.locks) ? rec.locks.length : 0;
  const exercises = Array.isArray(rec.exercises) ? rec.exercises.length : 0;
  const rank = computeRank({ locks, exercises, bestStreak: streak.best ?? 0 });
  if ($('rank-pill')) {
    $('rank-pill').textContent = `${rank.code} · ${rank.title}`;
    $('rank-pill').title = `Service Record: ${locks} locks, ${exercises} exercises, best streak ${streak.best ?? 0}`;
  }
  if ($('record-summary')) {
    $('record-summary').textContent = `${rank.title} (${rank.code}) · ${locks} LOCKS · ${exercises} EXERCISES · STREAK ${streak.current ?? 0}`;
  }
  return rank;
}

export function markLockSolved(store, n) {
  const rec = store.get('record') ?? { locks: [], exercises: [] };
  if (!Array.isArray(rec.locks)) rec.locks = [];
  if (!rec.locks.includes(n)) {
    rec.locks.push(n);
    try { store.set('record', rec); } catch { /* full */ }
  }
  updateServiceRecord(store);
}

// load() asks the station for this week's exercise. now() is the station's time in milliseconds.
export function startExercise({ load, submitClear, store, now, address }) {
  let exercise = null;
  let over = false; // a newer one is up, so the station won't take names for this one
  let progress = { id: null, stage: 0, rewards: [], finalAnswer: null, clearedHandle: null };

  const note = (text) => { if ($('ex-note')) $('ex-note').textContent = text; };

  function save() {
    try { store.set('exercise', progress); } catch { /* full */ }
  }

  function recordCleared(exId) {
    const rec = store.get('record') ?? { locks: [], exercises: [] };
    if (!Array.isArray(rec.exercises)) rec.exercises = [];
    if (!rec.exercises.includes(exId)) {
      rec.exercises.push(exId);
      try { store.set('record', rec); } catch { /* full */ }
    }
    updateServiceRecord(store);
  }

  function renderRoster(roster = []) {
    if (!$('ex-roster')) return;
    if (!roster.length) {
      $('ex-roster').replaceChildren(Object.assign(document.createElement('li'), {
        className: 'roster-empty',
        textContent: 'No operators logged yet. Be first on the board.',
      }));
      return;
    }
    $('ex-roster').replaceChildren(...roster.map((entry, idx) => {
      const li = document.createElement('li');
      const when = Number.isFinite(entry.at) ? new Date(entry.at).toISOString().slice(0, 16).replace('T', ' ') + 'Z' : '--';
      li.append(
        Object.assign(document.createElement('span'), { className: 'roster-num mono', textContent: `#${String(idx + 1).padStart(2, '0')}` }),
        Object.assign(document.createElement('span'), { className: 'roster-handle mono', textContent: entry.handle }),
        Object.assign(document.createElement('time'), { className: 'mono', textContent: when }),
      );
      return li;
    }));
  }

  function render() {
    if (!exercise) return;
    $('exercise').hidden = false;
    $('ex-title').textContent = `${exercise.id}: ${exercise.title}`;
    $('ex-brief').textContent = exercise.brief;
    if ($('cond-badge')) {
      $('cond-badge').textContent = `COND 4 · ${exercise.id} ACTIVE`;
      $('cond-badge').classList.add('active');
    }

    const done = progress.stage >= exercise.stages.length;
    $('ex-steps').replaceChildren(...exercise.stages.map((st, idx) => {
      const li = document.createElement('li');
      const state = idx < progress.stage ? 'cleared' : idx === progress.stage ? 'active' : 'locked';
      li.className = `ex-step ${state}`;
      li.append(
        Object.assign(document.createElement('span'), { className: 'mono ex-step-tag', textContent: `STAGE ${idx + 1}` }),
        Object.assign(document.createElement('strong'), { textContent: st.title }),
      );
      if (state === 'cleared' && progress.rewards[idx]) {
        li.append(Object.assign(document.createElement('p'), { className: 'ex-reward', textContent: progress.rewards[idx] }));
      } else if (state === 'active') {
        li.append(Object.assign(document.createElement('p'), { className: 'ex-prompt', textContent: st.prompt }));
        if (st.hint) li.append(Object.assign(document.createElement('p'), { className: 'ex-hint mono', textContent: `INTERCEPT: ${st.hint}` }));
      }
      return li;
    }));

    $('ex-form').hidden = done;
    $('ex-cleared').hidden = !done;
    if ($('ex-roster-form')) $('ex-roster-form').hidden = !done || over || Boolean(progress.clearedHandle);
    if (done) {
      $('ex-final-msg').textContent = progress.rewards.at(-1) ?? 'Exercise cleared.';
    }
    renderRoster(exercise.roster);
  }

  if ($('ex-form')) {
    $('ex-form').onsubmit = (e) => {
      e.preventDefault();
      if (!exercise || progress.stage >= exercise.stages.length) return;
      const ans = $('ex-answer').value;
      const idx = progress.stage;
      const reward = openStage(exercise.id, idx, ans, exercise.stages[idx].box);
      if (!reward) {
        note('Negative. Authenticator did not match. Check the intercept and try again.');
        return;
      }
      progress.rewards[idx] = reward;
      progress.stage = idx + 1;
      if (progress.stage >= exercise.stages.length) {
        progress.finalAnswer = ans;
        recordCleared(exercise.id);
        note(over ? `${exercise.id} cleared.` : `${exercise.id} cleared. Log a disposable operator handle on the roster below (never your private call sign).`);
      } else {
        note(`Stage ${idx + 1} authenticated. Proceeding to Stage ${idx + 2}.`);
      }
      $('ex-answer').value = '';
      save();
      render();
    };
  }

  if ($('ex-roster-form')) {
    $('ex-roster-form').onsubmit = async (e) => {
      e.preventDefault();
      if (!exercise || !progress.finalAnswer) return;
      const handle = cleanHandle($('ex-handle').value);
      if (!validHandle(handle)) {
        note('Use 2 to 24 letters, numbers, spaces, dots, underscores, or hyphens.');
        return;
      }
      $('ex-roster-btn').disabled = true;
      try {
        const key = clearKeyOf(exercise.id, progress.finalAnswer);
        const proof = rosterProof(key, handle);
        const res = await submitClear({ id: exercise.id, handle, proof });
        if (!res.ok) {
          note(res.error || 'Could not log handle right now.');
          return;
        }
        progress.clearedHandle = handle;
        progress.finalAnswer = null;
        exercise.roster = res.roster ?? exercise.roster;
        save();
        note(`Logged as ${handle} on the ${exercise.id} roster.`);
        render();
      } catch {
        note('Station did not respond. Try again in a moment.');
      } finally {
        $('ex-roster-btn').disabled = false;
      }
    };
  }

  if ($('ex-copy')) {
    const shareCard = () => `COLDFREQ · ${exercise.id} (${exercise.title})\n★★★ ALL 3 STAGES CLEARED · RANK: ${updateServiceRecord(store).title}\n${address}`;
    if ($('ex-post')) $('ex-post').onclick = () => { $('ex-post').href = `https://x.com/intent/post?text=${encodeURIComponent(shareCard())}`; };
    $('ex-copy').onclick = async () => {
      try {
        await navigator.clipboard.writeText(shareCard());
        note('Exercise share card copied.');
      } catch {
        note('Browser blocked clipboard copy.');
      }
    };
  }

  updateServiceRecord(store);

  function show(data) {
    exercise = data;
    over = false;
    $('ex-new').hidden = true;
    $('ex-answer').value = $('ex-handle').value = '';
    note('');
    if (!data) {
      $('exercise').hidden = true;
      $('cond-badge').textContent = 'COND 5 · ROUTINE WATCH';
      $('cond-badge').classList.remove('active');
      return;
    }
    const fresh = { id: data.id, stage: 0, rewards: [], finalAnswer: null, clearedHandle: null };
    const prev = store.get('exercise');
    progress = prev?.id === data.id && Number.isInteger(prev.stage) ? { ...fresh, ...prev } : fresh;
    render();
  }

  $('ex-new').onclick = async () => {
    try {
      show(await load());
      moveFocus($('ex-answer'), $('ex-new'));
    } catch { note('Station did not respond. Try again in a moment.'); }
  };

  return daily(now, async () => {
    let data;
    try { data = await load(); } catch { return false; }
    if (exercise && data?.id === exercise.id) {
      exercise.roster = data.roster;
      renderRoster(data.roster);
    } else if (exercise && (progress.stage > 0 || $('ex-answer').value || $('ex-handle').value)) {
      // Someone is working on this one or reading how it ended, so let them choose.
      over = true;
      $('ex-new').hidden = !data;
      render();
      note('This exercise is over, so its roster is closed. You can still finish it here.');
    } else show(data);
    return true;
  });
}
