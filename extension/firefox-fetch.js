// Firefox treats the station as same-origin only while the extension has access to it. This makes a request fail before it's sent
// if access has just been taken away. Otherwise it would go out with this install's permanent ID on it.
const ask = globalThis.fetch;
globalThis.fetch = (url, options) => ask(url, { ...options, mode: 'same-origin' });
