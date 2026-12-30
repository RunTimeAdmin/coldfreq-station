// Background worker for X-Wing packet decryption and Hashcash PoW solving
// so heavy crypto never blocks the 3D lock or waterfall on the main thread.
import { open } from './crypto.js';
import { solvePow } from './pow.js';

let secretKey = null;

self.onmessage = ({ data }) => {
  if (data.type === 'key') {
    if (secretKey) secretKey.fill(0);
    secretKey = data.secretKey ? new Uint8Array(data.secretKey) : null;
    return;
  }
  if (data.type === 'clear') {
    if (secretKey) secretKey.fill(0);
    secretKey = null;
    return;
  }
  if (data.type === 'open') {
    try {
      const key = data.key ?? secretKey; // a key made from five words comes with each request
      const results = key ? data.packets.map((p) => open(key, p)) : data.packets.map(() => null);
      self.postMessage({ id: data.id, results });
    } catch {
      self.postMessage({ id: data.id, results: null });
    }
    return;
  }
  if (data.type === 'pow') {
    try {
      const nonce = solvePow(data.packet, data.bits, { epoch: data.epoch });
      self.postMessage({ id: data.id, nonce });
    } catch {
      self.postMessage({ id: data.id, nonce: null });
    }
  }
};
