// Encrypts what this browser saves: the key, opened messages and erased message ids.
// scrypt is deliberately slow and uses 128 MB, so guessing passphrases on a stolen copy is expensive.
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

export const PASS_MIN = 12;
export const PASS_MAX = 200;
const COST = { N: 2 ** 17, r: 8, p: 1, dkLen: 32, maxmem: 2 ** 28 };
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
export const derive = (pass, salt) => scryptAsync(new TextEncoder().encode(pass.normalize('NFKC')), salt, COST);

// A lock is { salt, key }. It lives in memory only.
export async function newLock(pass) {
  const salt = random(16);
  return { salt, key: await derive(pass, salt) };
}

export function closeVault({ salt, key }, data) {
  const nonce = random(24);
  const box = xchacha20poly1305(key, nonce, salt).encrypt(new TextEncoder().encode(JSON.stringify(data)));
  return { salt: bytesToHex(salt), nonce: bytesToHex(nonce), box: bytesToHex(box) };
}

// Returns { lock, data }, or null for a wrong passphrase or a damaged vault.
export async function openVault(pass, vault) {
  let salt;
  try { salt = hexToBytes(vault.salt); } catch { return null; }
  return openWithKey(await derive(pass, salt), vault); // derive throws if the device is out of memory, which isn't a wrong passphrase
}

export function openWithKey(key, vault) {
  try {
    const [salt, nonce, box] = [vault.salt, vault.nonce, vault.box].map(hexToBytes);
    const plain = xchacha20poly1305(key, nonce, salt).decrypt(box);
    return { lock: { salt, key }, data: JSON.parse(new TextDecoder().decode(plain)) };
  } catch {
    return null;
  }
}
