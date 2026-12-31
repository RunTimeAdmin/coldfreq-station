// Opens the vault with Face ID, a fingerprint or the device's PIN, next to the passphrase. The device, or a password manager, keeps
// a passkey that turns a fixed input into a secret once it has checked who's there. That secret locks a copy of the vault's key.
// The station is never involved: nothing signs anyone in, so the challenges are thrown away.
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { closeVault, openWithKey } from './vault.js';

const random = (n) => crypto.getRandomValues(new Uint8Array(n));

export async function canUsePasskey() {
  try {
    if (/^[\d.]+$|:/.test(location.hostname)) return false; // passkeys need a name, not an IP address
    if (!await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()) return false;
    return (await PublicKeyCredential.getClientCapabilities?.())?.['extension:prf'] !== false;
  } catch {
    return false;
  }
}

// Returns { id, input }, or null if this device can't make secrets. The name is what the device's password list shows,
// and that list can sync, so it leaves out the call sign.
export async function makePasskey() {
  const input = random(32);
  const name = `ColdFreq, ${new Date().toISOString().slice(0, 10)}`; // the day tells an old one from a new one
  const made = await navigator.credentials.create({ publicKey: {
    challenge: random(32),
    rp: { name: 'ColdFreq' },
    user: { id: random(16), name, displayName: name },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    // Android only makes secrets for passkeys it can find by itself, so it has to be that kind.
    authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', userVerification: 'required' },
    extensions: { prf: { eval: { first: input } } },
  } });
  if (!made.getClientExtensionResults().prf?.enabled) return null;
  return { id: bytesToHex(new Uint8Array(made.rawId)), input: bytesToHex(input) };
}

// A password manager can answer in place of the device, and some get this wrong. A Uint8Array made from text or an empty answer
// is empty or all zeros, and anyone could guess that, so take only 32 real bytes.
function realSecret(x) {
  const bytes = ArrayBuffer.isView(x) ? new Uint8Array(x.buffer, x.byteOffset, x.byteLength)
    : Object.prototype.toString.call(x) === '[object ArrayBuffer]' ? new Uint8Array(x)
    : Array.isArray(x) && x.every((b) => Number.isInteger(b) && b >= 0 && b < 256) ? Uint8Array.from(x) : null; // 1Password sends a plain list
  return bytes?.length === 32 && bytes.some((b) => b !== bytes[0]) ? bytes : null;
}

// Asks for the face, finger or PIN. Returns null if no secret came back. Throws if the person cancels.
async function secretOf({ id, input }, signal) {
  const got = await navigator.credentials.get({ signal, publicKey: {
    challenge: random(32),
    allowCredentials: [{ type: 'public-key', id: hexToBytes(id), transports: ['internal'] }],
    userVerification: 'required',
    extensions: { prf: { eval: { first: hexToBytes(input) } } },
  } });
  if (!(new Uint8Array(got.response.authenticatorData)[32] & 4)) return null; // it didn't check who's there
  const secret = realSecret(got.getClientExtensionResults().prf?.results?.first);
  return secret ? hkdf(sha256, secret, undefined, new TextEncoder().encode('coldfreq-passkey-1'), 32) : null;
}

// What to save so the passkey opens this lock, or null.
export async function addPasskey(passkey, lock) {
  const secret = await secretOf(passkey);
  return secret && { ...passkey, ...closeVault({ salt: lock.salt, key: secret }, bytesToHex(lock.key)) };
}

// A new passphrase makes a new salt, which leaves an old passkey behind.
export const fitsVault = (saved, vault) => Boolean(saved?.id && vault?.salt && saved.salt === vault.salt);

// Returns the same as openVault().
export async function openWithPasskey(saved, vault, signal) {
  const secret = await secretOf(saved, signal);
  const key = secret && openWithKey(secret, saved)?.data;
  return key ? openWithKey(hexToBytes(key), vault) : null;
}
