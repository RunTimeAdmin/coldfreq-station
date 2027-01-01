// The nickname box under your call sign: asks the station for an amount, waits for the burn, then claims the name.
// It never talks to a wallet or to Solana. The person sends the tokens from their own wallet app.
import { BURN_ADDRESS, CHALLENGE_SIZE, NAME_MAX, NAME_MIN, answerChallenge, claimCode, cleanName, codeHash, formatAmount } from './names.js';
import { readBytes } from './feed.js';

const CHECK_EVERY = 30_000;
const TRY_LATER = "That didn't reach the station. Try again in a minute.";
const WHY = {
  taken: 'That name is taken, or looks too much like one that is. Try another.',
  blocked: "That name isn't available. Try another.",
  named: 'This call sign already has a name.',
  late: 'Your last amount ran out a few minutes ago. Press the button again in ten minutes. If you already sent it, your burn should show up then, so don\'t send another.',
  unpaid: "The station hasn't seen your burn yet.",
  full: "Every name this station has room for is taken. Your burn still counts if that changes.",
};

// getMe returns the unlocked call sign or null, myName its nickname or undefined. claimed runs after a claim worked.
// sells is false in the extension, where a burn made on the website can be claimed but the payment steps are left out.
export function startNames({ $, call, getMe, myName, claimed, sells }) {
  let state = null; // the station's last answer
  let timer = null;
  let busy = false;
  const note = (text) => { $('name-note').textContent = text; };
  const post = (job, body) => call(`/api/names/${job}`, { method: 'POST', body: body instanceof Uint8Array ? body : JSON.stringify(body) });
  const code = () => claimCode(getMe().seed);

  function draw() {
    const name = getMe() && myName();
    $('name-title').textContent = name ? `Your name is ${name}` : 'Get a name for your call sign';
    $('name-have').hidden = !name;
    $('name-want').hidden = Boolean(name);
    if (name) return;
    const at = state?.state;
    if (!sells) {
      $('name-pay').hidden = at === 'paid'; // says how to get one on the website
      $('name-paid').hidden = $('name-ask').hidden = at !== 'paid';
      $('name-button').textContent = 'Claim it';
      $('name-button').disabled = busy;
      return;
    }
    $('name-pay').hidden = at !== 'waiting';
    $('name-paid').hidden = at !== 'paid';
    $('name-price').textContent = at !== 'none' || !state ? '' : state.tokens ? `Right now that's about ${state.tokens.toLocaleString('en-US')} COLDFREQ. The exact amount comes next.` : "New names are on hold while the station checks the price and earlier payments. That can take 20 minutes. You can leave this open, and it will change by itself.";
    $('name-ask').hidden = at === 'waiting';
    const noPrice = at === 'none' && !state.tokens;
    $('name-button').textContent = at === 'paid' ? 'Claim it' : noPrice ? 'On hold' : 'Get the amount';
    $('name-button').disabled = busy || !state || noPrice;
    if (at === 'waiting') {
      $('name-amount').textContent = formatAmount(state.units);
      $('name-until').textContent = new Date(state.until).toLocaleString();
    }
  }

  async function check() {
    if (!getMe() || myName() || busy) return draw();
    try {
      const res = await post('status', { code: codeHash(code()) });
      if (!res.ok) throw new Error();
      const before = state?.state;
      state = await res.json();
      if (before === 'waiting' && state.state === 'paid') note('Your burn arrived. Press Claim it to get your name.');
    } catch {
      note(TRY_LATER);
    }
    draw();
  }

  async function claim(name) {
    const me = getMe();
    const asked = await post('challenge', me.publicKey);
    if (asked.status === 404) return "Your call sign isn't on the station's list. Reload, unlock and try again.";
    if (asked.status === 429) return 'Too many tries from your network. Wait ten minutes. Your burn still counts.';
    if (!asked.ok) return TRY_LATER;
    const challenge = await readBytes(asked, CHALLENGE_SIZE);
    if (challenge.length !== CHALLENGE_SIZE) return TRY_LATER;
    const id = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', challenge)), (b) => b.toString(16).padStart(2, '0')).join('');
    const res = await post('claim', { id, name, code: code(), mac: answerChallenge(me.secretKey, challenge, name, me.sign, code()) });
    if (res.status === 409) return WHY[await res.text()] ?? TRY_LATER;
    if (res.status !== 204) return TRY_LATER;
    await claimed();
    return `You're ${name}. Other people's pages pick it up within about ten minutes.`;
  }

  $('name-form').onsubmit = async (e) => {
    e.preventDefault();
    const name = cleanName($('name-pick').value);
    if (!name) return note(`A name has ${NAME_MIN} to ${NAME_MAX} letters, A to Z, with no numbers or spaces.`);
    if (busy || !getMe() || !state || (!sells && state.state !== 'paid')) return;
    if (state.state === 'paid' && !confirm(`Claim ${name}? It can't be changed, moved or sold, and everyone can see which call sign it belongs to.`)) return;
    busy = true;
    draw();
    note(state.state === 'paid' ? 'Claiming your name' : 'Asking for an amount');
    try {
      if (state.state === 'paid') note(await claim(name));
      else {
        const res = await post('order', { code: codeHash(code()), name });
        if (res.status === 409) note(WHY[await res.text()] ?? TRY_LATER);
        else if (res.status === 429) note('Too many tries from your network. Wait ten minutes.');
        else if (res.status === 503) note("The station can't offer names right now. Try again later.");
        else if (!res.ok) note(TRY_LATER);
        else { state = await res.json(); note(''); }
      }
    } catch {
      note(TRY_LATER);
    } finally {
      busy = false;
      draw();
    }
  };

  const copy = (id, text, what) => { $(id).onclick = async () => {
    try { await navigator.clipboard.writeText(text()); note(`${what} copied.`); } catch { note("Couldn't copy. Select it and copy it by hand."); }
  }; };
  if (sells) {
    copy('name-copy-amount', () => $('name-amount').textContent, 'Amount');
    copy('name-copy-address', () => BURN_ADDRESS, 'Address');
    $('name-address').textContent = BURN_ADDRESS;
  }

  $('name-box').ontoggle = () => {
    clearInterval(timer);
    if (!$('name-box').open) return;
    check();
    timer = setInterval(() => { if (!document.hidden && (!state || state.state === 'waiting' || (state.state === 'none' && !state.tokens))) check(); }, CHECK_EVERY);
  };
  return { draw };
}
