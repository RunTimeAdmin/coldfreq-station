# How ColdFreq works

The packet format, the broadcast schedule, what gets stored and what can still leak. The [README](../README.md) has the short version.

## Call signs

Your browser makes a key pair. The call sign is 100 bits of the public key's SHA-256 hash, so the station can't hand out a different key under your name.

That makes the call sign weaker than the encryption. Finding another key with the same call sign takes about 2^100 tries on ordinary computers. A large quantum computer running Grover's algorithm would need about 2^50 steps, one after another, each making a whole key pair. No such machine exists. If one did, it could pose as a call sign to new senders. It couldn't read messages sent to the real key.

To send, the browser downloads the whole list of public keys and finds the right one itself. If the name isn't on the list, the browser sends filler anyway, so leaving a name off doesn't show the station who you wanted.

The list comes in blocks of up to 1,250 keys. The page keeps them in memory until you close it, so sending again only downloads the blocks that changed, and it always takes all of those. The list holds 20,000 keys, about 24 MB. When it's full, each new key takes the place of a random one, and whoever was dropped is listed again the next time they unlock.

An invite link carries a call sign and its public key after the `#`, which browsers don't send to the server. The page checks that the key belongs to the call sign. With the key in hand, a sender doesn't need the station to list it. A short link with only the call sign is there for apps that won't take 1,700 characters. Whatever app the link is shared through can read it, and it can stay in the browser's history.

## Packets

Every packet is 2,138 bytes, whatever is in it:

| Bytes | What |
|---|---|
| 1,120 | X-Wing ciphertext (ML-KEM-768 and X25519), which carries a fresh key for this packet |
| 2 | Text length, plus one bit that says whether there's a code-word proof |
| 1,000 | The text in UTF-8, padded with zeros. Accents and emoji take more than one byte. A proof takes the last 20 bytes. |
| 16 | Poly1305 tag |

Everything after the first row is encrypted with ChaCha20-Poly1305. **Raw wire** on the receiver shows the live packet, and **LAB** explains each part.

## Broadcasts

Every slot airs five packets, always. Each place in a slot airs filler half the time, and whenever the queue is empty. Filler is a real packet locked to a key the station throws away. Messages are picked at random from the queue and put in random places, and packets are deleted after 24 hours.

The voice reads 25 digits taken from the first packet's hash. The other four packets are silent. A short intro plays on the first full broadcast after you tune in and then every five minutes, whether or not a message is waiting.

Up to four background workers try the packets, so the page stays smooth while it catches up. Each one holds a copy of the key while the page is open. Coming back after a full day means about 31 MB and 14,400 tries. That took 18 seconds in Chrome with the page slowed four times, though the slowdown may not reach the workers. It hasn't been timed on a real phone.

The number per slot is `PER_SLOT` in `server.js`. The page and extension accept up to ten, so it can go up without breaking installed copies. Ten doubles the download and the checking time.

## Code words

Two contacts can save the same code word to prove who wrote what. The browser turns it into a key with scrypt, mixing in both call signs, and puts a 16-byte HMAC-SHA256 inside the locked packet. It covers the text, both call signs and the time it was sent. The station can't tell which messages have one.

## The two-person rule

The browser locks the message with a random key, splits the key in half and sends each half to a different person in its own packet, along with the locked text. The locked text is always the same size, so one half can't open it or show how long the message is. These messages hold up to 685 bytes and can't carry a code-word proof. The station sees two packets arrive together, which hints that someone used it.

## What the browser saves

The key, contacts, opened messages and erased message ids are encrypted with XChaCha20-Poly1305 under a passphrase, using scrypt (N=2^17, r=8, p=1). The passphrase is needed on every page load and can't be reset. It can be changed by someone who knows the current one, but the key inside stays the same, so a copy of the browser's data taken earlier still opens with the old passphrase.

Erased message ids are kept for good, because someone who recorded a broadcast can send it again once the station has forgotten it. The recovery key brings back the call sign and the last 24 hours of messages, but not contacts or erased ids. A backup file holds everything the vault does, encrypted the same way under the passphrase in use when it was saved. Anyone who gets a copy can try guesses at that passphrase. The last slot checked is saved in the clear, and only once a catch-up has ended. The next unlock tells the station that slot, so a place saved halfway through could show which packet was yours. Closing the page during a catch-up means it starts over. If the browser runs out of space for messages, the next unlock checks the full day again.

## What can still leak

Someone who floods the queue with their own packets can estimate how busy the station is, and guess a little better than chance which packets are real.

The station also tells everyone when the wait is long, so people know before they send. While it does, listeners can tell that about half of the packets are real. It only gives a rough step (10, 30 or 60 minutes), checked every five minutes, because an exact count would show how many real packets aired in each slot.

The station sees the internet address that sent a packet and when, and which address registered a key. It also knows which slots were filler. The app doesn't log any of this, but whoever runs the server could.

Whoever has a stolen recovery key can also try guesses at your code words, using the proofs inside the packets it opens.

A code word only convinces the two people who share it, since either of them could have made the proof. If you save the wrong person's call sign and send them a proven message, they can try guesses at the code word on their own computer. Scrypt makes each guess slow, but a short or common phrase could still fall. A proof is good for 12 hours after sending, so an old message aired again later shows as not proven. Your browser also checks its own clock, so a station that lies about the time can stretch that to about a day and a half at most. If your clock is an hour or more fast, some real proofs can show as not proven too. Proofs are checked once, when a message arrives. They use the sender's own clock, and nothing is sent if that clock and the station's are more than 5 minutes apart.

## Limits

The station airs about five messages a minute, so sending is limited. Each network can send 10 messages in a burst and about 30 an hour. Once 100 messages are waiting, that drops to two an hour, which keeps places for people who haven't sent lately. Past 250 it's two in twelve hours. A large enough flood from many networks at once can still fill the queue and keep new messages out.

New call signs, requests and downloads are limited as well (5 new call signs at once and 20 a day, 150 MB per 10 minutes, enough for about four people catching up on a full day). An IPv6 /64 counts as one network. Blocks of addresses have limits of their own, so renting a lot of them together doesn't help much: an IPv4 /24 gets 16 times one network's share, an IPv6 /48 gets four times and a /32 gets 64 times. People behind one shared address share its limits. The counts are kept in memory by address, for up to a day, and a restart clears them.

Replies still being sent are capped too: 20 MB at once for a network and 150 MB for the whole station. No network can hold more than a quarter of the room that's left, so a few of them can't take it all. Each has 20 seconds to get through. Otherwise a few people asking for the full day and never reading it could fill the station's memory. The cap needs the `tcp_wmem` setting that the compose files make, because Linux otherwise holds megabytes for each slow visitor by itself. It does nothing on Windows. Enough networks holding downloads open together can still use up the station's share and keep everyone else from getting broadcasts.

Sending also costs a short proof of work, well under a second on a PC. It slows a flood down a little. The limits per network do most of the work.

## Requests

The station answers these requests:

| Request | What |
|---|---|
| `GET /api/broadcasts?since=SLOT` | Up to 50 slots after that one, in binary (`src/feed.js`) |
| `GET /api/keys/index` | 16 bytes for each block of the call sign list, which change when the block does |
| `GET /api/keys?block=N` | One block, up to 1,250 public keys of 1,216 bytes each |
| `POST /api/keys` | Adds a public key |
| `POST /api/send` | Queues one packet, with its proof of work in `X-ColdFreq-PoW` |
| `GET /api/puzzle` | Today's lock |
| `GET /api/exercise` | This week's exercise and its list of names |
| `POST /api/exercise/clear` | Adds a name, with a proof made from the last answer |

## Where things are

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
