# ColdFreq

**Everyone hears it. One person can read it.**

ColdFreq is a private messenger built like a Cold War numbers station. Every message goes out to everybody, and only the right key opens it.

![The ColdFreq receiver: a waterfall display above 25 glowing amber digits, with a countdown to the next broadcast](docs/receiver.png)

Shortwave stations used to read strings of numbers to anyone who cared to listen. You could hear every word and still have no idea who it was for. That second part is what most messengers lose: the server can't read your message, but it knows who you wrote to.

So this one doesn't deliver anything. Every 30 seconds the station broadcasts five locked packets to every listener, and a voice reads out numbers from the first. Some packets are messages and most are filler. Your browser tries its key on all of them and keeps quiet about which one opened.

You don't need an account, an email address, a phone number or a wallet.

> **Status:** working prototype. Nobody outside the project has reviewed the security, so don't use it for anything that could hurt you if it leaked. [coldfreq.com](https://coldfreq.com) is in private testing.

## Try it

You need [Node](https://nodejs.org) 22.13 or newer.

```
npm ci
npm start
```

Open `http://localhost:5195` and press **Tune in**. To play both sides, open `http://127.0.0.1:5195` as well. The browser treats that as a different site, so you get a second call sign and can write to yourself.

When a message for you airs, it lands like this:

![A paper slip headed Decoded for you. It reads: The tea is warm again tonight. Meet me at the old transmitter. Bring your own cup.](docs/message.png)

## How a message travels

```mermaid
flowchart LR
  A["Your browser<br/>finds their key, locks the message"] -->|2,138 bytes| Q
  subgraph Station
    Q[("Queue")] --> T["Every 30 seconds:<br/>5 packets"]
    F["Filler, locked to keys<br/>nobody has"] --> T
  end
  T -->|all 5| B["Their browser<br/>opens one"]
  T -->|all 5| C["Everyone else's browser<br/>opens nothing"]
```

1. You get a call sign. Your browser makes the key pair. The call sign is a fingerprint of the public key, so the station can't pass off a different key as yours.
2. You write to someone. Your browser downloads the whole list of public keys and finds theirs itself, so the station never hears a name.
3. It gets locked. A two-letter message and a full 1,000 bytes come out the same size as each other, and the same size as filler.
4. It airs. Messages are picked at random and mixed with filler. At least some filler is likely in every broadcast, even when the queue is full.
5. Everyone tries it. One browser opens it. The station erases it after 24 hours.

The locks are X-Wing (ML-KEM-768 with X25519) and ChaCha20-Poly1305, from Paul Miller's [noble](https://paulmillr.com/noble/) libraries. The ML-KEM half is there for people recording broadcasts today in the hope of a quantum computer later.

## What it protects

| | |
|---|---|
| The words | Yes |
| Who a message is for | Yes, apart from some [small leaks](docs/how-it-works.md#what-can-still-leak) |
| Who sent it | Hidden from listeners. The station sees the internet address that sent it, unless you reach it over [Tor](SELF-HOSTING.md#6-tor-onion-service). |
| Your saved key, contacts and messages | Encrypted in the browser under your passphrase |
| Old messages, if your recovery key is stolen | **No.** The key opens every packet the thief saved. |
| You, if the server is taken over | **Not on the website.** It could send altered code that copies your key. |

The last row is the weak spot of nearly every encrypted web app. The [browser extension](docs/extension.md) fixes most of it by carrying its own copy of the code, so the station only supplies data.

[How it works](docs/how-it-works.md) has the packet layout, the numbers behind the flood limits and the full list of what can leak.

## More on the dial

- **Code words.** Save the same one as a contact, and their messages are marked as proven. Without it, a message could be from anyone.
- **The two-person rule.** Split a message between two people, so neither can open it alone.
- **LAB** takes a live packet apart byte by byte, and **1-click demo** locks and opens one in about five seconds. Both are handy in a class.
- **The weekly exercise.** Three ciphers in a row, with a public roster for anyone who finishes.
- **The daily lock.** Five steel rings and one code. Everybody gets the same one, drawn by a single WebGL shader with no 3D library.

![The daily lock: five steel number rings beside a list of codes that failed and how close each one was](docs/lock.png)

## Run a station

For a club, a class or a CTF team, there's a Docker setup, a Tor onion service, and tools for making your own locks and ciphers. The ones in this repository are samples.

```
docker compose -f docker-compose.selfhost.yml up -d --build
```

That's enough for your own PC. A public station needs HTTPS and two settings, all in [SELF-HOSTING.md](SELF-HOSTING.md).

## The code

The server is plain Node and SQLite, with no framework. The page is plain JavaScript bundled with esbuild. Three packages run in production, all from noble and pinned to exact versions. Nothing loads from another site.

| Where | What |
|---|---|
| `server.js`, `limits.js` | The station: broadcasts, key list, web requests, limits |
| `src/crypto.js` | Packet format, call signs, locking and opening |
| `src/codeword.js`, `src/twoperson.js` | Code-word proofs and split messages |
| `src/vault.js`, `src/pow.js`, `src/feed.js` | Saved data, proof of work, the format slots travel in |
| `src/app.js`, `src/decrypt.worker.js` | The page, and the workers that try packets |
| `src/audio.js`, `src/lock3d.js` | The radio voice and the 3D lock |
| `src/puzzle*.js`, `src/exercise*.js`, `src/daily.js` | The daily lock and weekly exercise |
| `public/`, `extension/`, `tools/`, `deploy/` | Pages, extension files, build tools, Docker and Tor files |

`npm test` runs everything in about a minute. Shortcuts taken on purpose are marked in the code, each with the point where it needs replacing: `git grep -nE '(#|//|/[*]) ?shortcut:'`.

## Still to do

- An outside security review.
- Protection from floods by several hundred networks at once.
- A key list that can hold more than 5,000 call signs.
- The extension in a browser store.
- A backup file that keeps contacts and code words. The recovery key brings back only the call sign and the last day of messages.

Found a hole? [SECURITY.md](SECURITY.md) says how to report it.

## Credits and licence

The voice was recorded with [Kokoro-82M](https://github.com/hexgrad/kokoro) (Apache-2.0). The fonts are League Gothic, Public Sans and B612 Mono, under the SIL Open Font License.

Copyright (C) 2026 RunTimeAdmin. ColdFreq is free software under the [GNU AGPL, version 3](LICENSE). You can use, change and share it. If you run a changed version for other people, you have to offer them its source code. The fonts keep their own licences, in `public/fonts`.
