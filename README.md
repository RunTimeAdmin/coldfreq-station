# ColdFreq

**Everyone hears it. One person can read it.**

ColdFreq is a private messenger built like a Cold War numbers station. Every message goes out to everybody, and only the right key opens it.

![The ColdFreq receiver: a waterfall display above 25 glowing amber digits, with a countdown to the next broadcast](docs/receiver.png)

Shortwave stations used to read strings of numbers to anyone who cared to listen. You could hear every word and still have no idea who it was for. That second part is what most messengers lose: the server can't read your message, but it knows who you wrote to.

So this one doesn't deliver anything. Every 30 seconds the station broadcasts five locked packets (ten when it's busy) to every listener, and a voice reads out numbers from the first. Some packets are messages and most are filler. Your browser tries its key on all of them and keeps quiet about which one opened.

You don't need an account, an email address, a phone number or a wallet.

> **Status:** working prototype. Nobody outside the project has reviewed the security, so don't use it for anything that could hurt you if it leaked. It runs at [coldfreq.com](https://coldfreq.com), open to everyone.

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
3. It gets locked. A two-letter message and a full page of text come out the same size as each other, and the same size as filler.
4. It airs. Messages are picked at random and mixed with filler. At least some filler is likely in every broadcast, even when the queue is full.
5. Everyone tries it. One browser opens it. The station erases it after 24 hours.

The locks are X-Wing (ML-KEM-768 with X25519) and ChaCha20-Poly1305, from Paul Miller's [noble](https://paulmillr.com/noble/) libraries. The ML-KEM half is there for people recording broadcasts today in the hope of a quantum computer later.

## What it protects

| | |
|---|---|
| The words | Yes |
| Who a message is for | Yes, apart from some [small leaks](docs/how-it-works.md#what-can-still-leak) |
| Who sent it | Hidden from listeners. The station sees the internet address that sent it, unless you reach it over [Tor](SELF-HOSTING.md#6-tor-onion-service). |
| Your saved key, contacts and messages | Encrypted in the browser under your passphrase, and by your device's face, fingerprint or PIN check if you turn that on |
| Old messages, if your recovery key is stolen | Yes, two to three days after they were sent, if they were locked with a [daily key](docs/how-it-works.md#daily-keys) and you've unlocked since. Send by words isn't. |
| You, if the server is taken over | **Not on the website.** It could send altered code that copies your key. |

The last row is the weak spot of nearly every encrypted web app. The [browser extension](docs/extension.md), now in the [Chrome Web Store](https://chromewebstore.google.com/detail/coldfreq/afjjdciciammnefpenoomhkgakecphob), fixes most of it by carrying its own copy of the code, so the station only supplies data.

[How it works](docs/how-it-works.md) has the packet layout, the sending limits and the full list of what can leak.

## More on the dial

- **Code words.** Save the same one as a contact, and their messages are marked as proven. Without it, a message could be from anyone.
- **Send by words.** For a friend with no call sign: tell them five words, and they can open that one freq.
- **The two-person rule.** Split a message between two people, so neither can open it alone.
- **LAB** takes a live packet apart byte by byte, and **1-click demo** locks and opens one in about five seconds. Both are handy for teaching.
- **The weekly exercise.** Three ciphers in a row, with a public roster for anyone who finishes.
- **The daily lock.** Five steel rings and one code, the same for everybody.

![The daily lock: five steel number rings beside a list of codes that failed and how close each one was](docs/lock.png)

## Run a station

For a club, a class or a CTF team, there's a Docker setup, a Tor onion service, and tools for making your own locks and ciphers. The ones in this repository are samples.

```
docker compose -f docker-compose.selfhost.yml up -d --build
```

That's enough for your own PC. To let other people in, run `./setup.sh` on a Linux server with a web address. It asks five questions and sets up HTTPS. [SELF-HOSTING.md](SELF-HOSTING.md) has the details, and the [class guide](docs/class-guide.md) is a 45-minute lesson for a college class, club or CTF team.

## The code

The station is Node and SQLite, and the page is plain JavaScript. The encryption comes from three noble packages, pinned to exact versions. Nothing loads from another site.

`npm test` runs the tests. [How it works](docs/how-it-works.md#where-things-are) lists what each file does.

## The token

There's a Solana token called COLDFREQ, and you don't need it to send or read messages. Its only address is `8dVr1wWY1Hz6t1GJP7pJTxKzYkpRScM8t3WXoaNFbond`. The [token page](https://coldfreq.com/token.html) covers what we earn from it and the risks.

## Found a hole?

[SECURITY.md](SECURITY.md) says how to report it.

## Credits and licence

The Operator and Robot voices were recorded with [Kokoro-82M](https://github.com/hexgrad/kokoro) (Apache-2.0). The Speech chip voice is made by `tools/make-chip-voice.py`, in the style of 1980s speech chips. The fonts are League Gothic, Public Sans and B612 Mono, under the SIL Open Font License.

Copyright (C) 2026 RunTimeAdmin. ColdFreq is free software under the [GNU AGPL, version 3](LICENSE). You can use, change and share it. If you run a changed version for other people, you have to offer them its source code. The fonts keep their own licences, in `public/fonts`.
