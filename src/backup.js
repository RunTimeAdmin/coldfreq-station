// The backup file: everything the vault holds, locked with the passphrase in use when it was saved.
import { hexToBytes } from '@noble/hashes/utils.js';
import { PUBLIC_KEY_SIZE, callSign, normalizeCallSign, seal } from './crypto.js';
import { cleanName } from './names.js';
import { readRecoveryKey } from './recovery.js';
import { closeVault, openVault } from './vault.js';

export const BACKUP_MAX = 20e6; // bytes. Browsers keep about 5 MB for a site, so a real one is far smaller.
const FORMAT = 'coldfreq-backup-1';

// The daily keys stay out, see packDays() in day-keys.js.
export const makeBackup = (lock, data) => JSON.stringify({ format: FORMAT, ...closeVault(lock, { ...data, days: undefined }) });

// Returns { lock, data }, 'not a backup' for some other file, or null if the passphrase is wrong or the file is damaged.
export async function openBackup(pass, text) {
  let file;
  try { file = JSON.parse(text); } catch { return 'not a backup'; }
  if (file?.format !== FORMAT) return 'not a backup';
  const found = await openVault(pass, file);
  const data = found && clean(found.data);
  return data && { lock: found.lock, data };
}

// Someone could hand out a file they made along with its passphrase, so take only what the page would have written itself.
function clean(data) {
  const seed = readRecoveryKey(data?.seed ?? '');
  if (!seed || ![data.inbox, data.erased, data.contacts].every(Array.isArray)) return null;
  const isText = (x) => typeof x === 'string';
  const isMessage = (m) => Number.isSafeInteger(m?.slot) && m.slot >= 0 && m.slot < 2 ** 32 && isText(m.id);
  const names = new Set(), signs = new Set();
  const blocked = (Array.isArray(data.blocked) ? data.blocked : []) // older files have none
    .filter((x) => isText(x?.name) && isText(x.sign) && normalizeCallSign(x.sign) === x.sign && Number.isSafeInteger(x.since))
    .map(({ sign, name, since }) => ({ sign, name, since }));
  return {
    seed: data.seed,
    inbox: data.inbox.filter((m) => isMessage(m) && isText(m.text)).map(({ slot, id, text, words, locked, from, by, nick }) => ({
      slot, id, text, ...(words === true && { words }), ...(locked === true && { locked }), ...(isText(from) && { from }),
      ...(isText(by) && normalizeCallSign(by) === by && { by, ...(isText(nick) && cleanName(nick) === nick && { nick }) }),
    })),
    erased: data.erased.filter(isMessage).map(({ slot, id }) => ({ slot, id })),
    contacts: data.contacts.flatMap((x) => {
      if (!isText(x?.name) || !x.name || !isText(x.sign) || normalizeCallSign(x.sign) !== x.sign) return [];
      const name = x.name.toLowerCase();
      if (names.has(name) || signs.has(x.sign)) return [];
      names.add(name);
      signs.add(x.sign);
      return [{ name: x.name, sign: x.sign, ...(/^[0-9a-f]{64}$/.test(x.code) && { code: x.code }), ...(belongs(x.key, x.sign) && { key: x.key }), ...(isText(x.nick) && cleanName(x.nick) === x.nick && { nick: x.nick }), ...(x.daily === true && { daily: true }) }];
    }),
    ...(blocked.length && { blocked }),
  };
}

// A key that isn't the contact's own would send their messages to someone else. One that can't be sealed to would break sending.
function belongs(key, sign) {
  if (typeof key !== 'string' || key.length !== PUBLIC_KEY_SIZE * 2) return false;
  try {
    const bytes = hexToBytes(key);
    if (callSign(bytes) !== sign) return false;
    seal(bytes, '');
    return true;
  } catch {
    return false;
  }
}
