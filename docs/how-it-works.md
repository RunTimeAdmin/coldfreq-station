# How ColdFreq works

The packet format, the broadcast schedule, what gets stored and what can still leak. The [README](../README.md) has the short version.

## Call signs

Your browser makes a key pair. The call sign is 100 bits of the public key's SHA-256 hash, so the station can't hand out a different key under your name.

That makes the call sign weaker than the encryption. Finding another key with the same call sign takes about 2^100 tries on ordinary computers. A large quantum computer running Grover's algorithm would need about 2^50 steps, one after another, each making a whole key pair. No such machine exists. If one did, it could pose as a call sign to new senders. It couldn't read messages sent to the real key.

To send, the browser downloads the whole list of public keys and finds the right one itself. If the name isn't on the list, the browser sends filler anyway, so leaving a name off doesn't show the station who you wanted.

The list comes in blocks of up to 250 keys. The page keeps them in memory until you close it, so sending again only downloads the blocks that changed, and it always takes all of those. The list holds 20,000 keys, about 24 MB. When it's full, each new key takes the place of a random one, and whoever was dropped is listed again the next time they unlock.

An invite link carries a call sign and its public key after the `#`, which browsers don't send to the server. The page checks that the key belongs to the call sign. With the key in hand, a sender doesn't need the station to list it, unless they've written to that call sign with a [daily key](#daily-keys) before. A short link with only the call sign is there for apps that won't take 1,700 characters. Whatever app the link is shared through can read it, and it can stay in the browser's history.

## Daily keys

On its own, one permanent key would open every freq sent to a call sign, old ones too. So the browser also makes a key for each day (X25519). It starts from a random number, and each day's secret comes from the one before, so an old one can't be worked out again. Two days after a day ends, that day's secret is deleted, or the next time you unlock if the page isn't open then. A backup file leaves them out.

When you unlock, the browser gives the station the public halves for the next 30 days, all at once. One a day would show everyone which days you were here. It proves the call sign is yours the way claiming a name does: the station locks a fresh secret to your public key, and the browser answers with an HMAC, made from that secret, over the call sign, the days and the keys. A page left open does this again every 12 hours, so if you change networks in between, the station can tie the new address to your call sign. If two browsers have the same call sign, the last one to do it is the one whose keys count.

`GET /api/days` gives everyone the whole table for today: 16 bytes of each public key's SHA-256 hash and that day's key. Keys for later days stay on the station. The table does show some things. If you stay away for a month, your entry goes, so anyone who keeps copies can tell about when you last unlocked. If you move to another browser, your key changes in the middle of a run.

To send, the browser downloads that table every time, whoever the freq is for. It locks the text twice. The outer layer is an ordinary X-Wing packet that says "for you, on this day". The inner one also needs the day's key, and uses the one-time X25519 key that every packet already carries, so the packet stays 2,138 bytes and looks like any other. It leaves 981 bytes for the text.

A thief with your recovery key and a recording can see that freqs came for you and on which days. They can't read ones whose daily key is gone. The daily key isn't post-quantum, so the recovery key and a large quantum computer together could. The freq itself is still protected by both halves of X-Wing.

If somebody has no daily key, the freq is locked to their permanent key alone and the page says so. Once you've written to a saved contact with one, the page won't go back: if it goes missing, or the station gives out one that doesn't work, filler is sent and the page says why. Locking does the same work in every case, so the time it takes doesn't tell the station which it was. The page also saves your contacts before every send, changed or not, for the same reason. The station could hand out a false daily key. It still couldn't read the freq, and neither could the person it's for.

Each half of a two-person message is locked with that person's daily key in the same way. If the station is hiding a key that a saved contact had before, no half goes out after that. Freqs locked to five words have no daily key.

A daily key is only in the browser that made it. After a restore on another device, freqs already sent to the old browser's key show up as "a freq came for you that this browser can't open".

## Packets

Every packet is 2,138 bytes, whatever is in it:

| Bytes | What |
|---|---|
| 1,120 | X-Wing ciphertext (ML-KEM-768 and X25519), which carries a fresh key for this packet |
| 2 | Text length, plus one bit that says whether there's a code-word proof |
| 1,000 | The text in UTF-8, padded with zeros. Accents and emoji take more than one byte. A proof takes the last 20 bytes. With a daily key, this holds the day and the inner layer, and 981 bytes are left for text. |
| 16 | Poly1305 tag |

Everything after the first row is encrypted with ChaCha20-Poly1305. **Raw wire** on the receiver shows the live packet, and **LAB** explains each part.

## Broadcasts

Every slot airs five packets, whether or not there are messages. When people are being told there's a wait, it airs ten. Each place in a slot airs filler half the time, and whenever the queue is empty. Filler is a real packet locked to a key the station throws away. Messages are picked at random from the queue and put in random places, and packets are deleted after 24 hours.

The voice reads 25 digits taken from the first packet's hash. The other packets are silent. A short intro plays on the first full broadcast after you tune in and then every five minutes, whether or not a message is waiting.

Up to four background workers try the packets, so the page stays smooth while it catches up. Each one holds a copy of the key while the page is open. Coming back after a full day means about 31 MB and 14,400 tries, or up to twice that if the station was busy. That took 18 seconds in Chrome with the page slowed four times, though the slowdown may not reach the workers. It hasn't been timed on a real phone.

The numbers are `PER_SLOT` and `PER_SLOT_BUSY` in `server.js`. The page and extension accept up to ten, so either can go up to that without breaking installed copies. Ten doubles the download and the checking time, which is why it isn't always ten.

## Code words

Two contacts can save the same code word to prove who wrote what. The browser turns it into a key with scrypt, mixing in both call signs, and puts a 16-byte HMAC-SHA256 inside the locked packet. It covers the text, both call signs and the time it was sent. The station can't tell which messages have one.

## Vanity names

A name stands in for a call sign. The station's table (`names` in `data/names.db`) has two columns, the name and the call sign. When the page downloads it, each name comes with the public key, and the page works the call sign out from that. So the station can't pair a call sign with somebody else's key. It could still give a name to the wrong call sign. The page shows the call sign next to the name, and once you've saved a contact it won't send to that name if the call sign changes.

A link like `coldfreq.com/#to=NIGHTOWL` carries only the name, after the `#`. The page looks it up in the table it already downloads, so the station isn't told which name the link was for. The table brings the key along, so the sender doesn't need the key list to have that person on it.

Every page downloads the whole table on a ten-minute timer, so the station can't tell who looked up whom, or that a signed message has just been opened.

**Paying.** The browser makes a claim code from the seed and sends its hash. The station answers with an amount nobody else has, using the six decimal places. The person sends exactly that to Solana's incinerator from their own wallet, and `burns.js` spots the amount on the public chain. The amount is wiped when the burn arrives and the code when it's used, so nothing stored ties a burn to a name.

**Claiming.** X-Wing keys can't sign. The station locks a fresh secret to the call sign's public key, and the browser answers with an HMAC, made from that secret, over the name, call sign and claim code. The browser never sends back anything it unlocked.

**Signing a message.** The X25519 halves of two X-Wing keys give both people the same secret. The sender puts their call sign, the slot and an HMAC in the packet's padding, 33 bytes in all. Only the person it's for can see or check it, and they can't prove it to anyone else, because they could have made it. It's good for 12 hours, like a code-word proof. It isn't post-quantum, and someone who steals your key can fake messages to you from anyone. A code word covers both.

**The price** comes from two public sources that have to agree within 10%. The station uses the middle of the last hour, and sells nothing if the latest price is more than 30% away from it or older than ten minutes. It also stops selling when the burns haven't been read for ten minutes, so nobody pays while payments aren't being counted.

**Finishing the burn.** Tokens in the incinerator can't come back out, but they count in the supply until someone has the token program burn them, which it lets anyone do. `finish-burns.js` looks every ten minutes and does it. It makes its own wallet to pay the network fee. That wallet needs a little SOL and never holds COLDFREQ. The key is in `data/fee-wallet`, or wherever `BURN_KEY` says.

**The supply.** `burns.js` also reads the total supply from Solana every ten minutes, and the station writes it into the token page with the time it was read.

Names are off unless `NAMES=on`. They also need `burns.js` running with the same `data` folder, and a list of words to refuse in `data/names-blocked.txt`. A few words such as COLDFREQ and ADMIN are always refused, and so is any name one letter away from them. `deploy/names.js` lists, removes, saves and restores names. The token and prices are ColdFreq's own, so another station has to change them in `burns.js` and the page.

## The two-person rule

The browser locks the message with a random key, splits the key in half and sends each half to a different person in its own packet, along with the locked text. The locked text is always the same size, so one half can't open it or show how long the message is. These messages hold up to 671 bytes and can't carry a code-word proof. The station sees two packets arrive together, which hints that someone used it.

## Five words

A freq can be locked to five random words instead of a call sign, for someone who doesn't have one. The browser picks them from a list of 2,048 (`src/words.js`), runs them through the same scrypt as the vault, and makes a key pair from the result. It seals an ordinary packet to that key. The reader's browser makes the same key from the words and tries it on the last 24 hours of packets, then on each new one. The words never go to the station, and sending makes the same requests as any other freq.

Five words are 55 bits. Everyone has every packet, so anyone can try guesses for as long as they like, and because the reader has nothing but the words, the salt is the same for everyone. One guess tests every freq ever sent this way. Scrypt makes each guess use 128 MB, which still leaves about 36 quadrillion to try. The page can already open freqs locked with the UTC day in the salt too, where one guess only tests that day's. It will send that way once the extension versions in the stores can open them. A call sign's key is far stronger, so use one for anything that has to stay secret for years.

Whoever has the words can read the freq, and can send another one to the same words, so these are never shown as proven.

## What the browser saves

The key, contacts, opened messages and erased message ids are encrypted with XChaCha20-Poly1305 under a passphrase, using scrypt (N=2^17, r=8, p=1). It has to be unlocked on every page load, and the passphrase can't be reset. The passphrase can be changed by someone who knows the current one, but the key inside stays the same, so a copy of the browser's data taken earlier still opens with the old passphrase.

Face ID or a fingerprint can open it too, if you turn that on (website only). The browser makes a passkey and asks it for a secret with the WebAuthn PRF extension, which the device or password manager gives after checking who's there. The browser refuses an answer that says nobody was checked, or that isn't 32 real bytes. It can't catch a password manager that lies. HKDF-SHA256 turns the secret into a key, and that key locks a copy of the vault's key with XChaCha20-Poly1305. The passkey never signs anyone in, and the station isn't told about it. Whoever can unlock the device can usually use its passkeys, so this is only as strong as the device's PIN for someone who has the device. Turning it off doesn't stop the passkey from opening a copy of the browser's data taken earlier, so the passkey should be deleted too.

Erased message ids are kept for good, because someone who recorded a broadcast can send it again once the station has forgotten it. The recovery key brings back the call sign, but not contacts, erased ids or daily keys. A backup file holds everything the vault does except daily keys, encrypted the same way under the passphrase in use when it was saved. Anyone who gets a copy can try guesses at that passphrase. The last slot checked is saved in the clear, and only once a catch-up has ended. The next unlock tells the station that slot, so a place saved halfway through could show which packet was yours. Closing the page during a catch-up means it starts over. If the browser runs out of space for messages, the next unlock checks the full day again.

## What can still leak

Someone who floods the queue with their own packets can estimate how busy the station is, and guess a little better than chance which packets are real.

The station also tells everyone when the wait is long, so people know before they send. While it does, listeners can tell that about half of the packets are real. It only gives a rough step (10 or 30 minutes), checked every five minutes, because an exact count would show how many real packets aired in each slot. Slots go to ten packets and back to five along with that step, so counting packets tells a listener nothing the warning didn't.

The station sees the internet address that sent a packet and when, and which address registered a key. It also knows which slots were filler. The app doesn't log any of this, but whoever runs the server could.

Whoever has a stolen recovery key can also try guesses at your code words, using the proofs inside the packets it opens. Daily keys keep them out of packets that were locked with one and are more than two or three days old.

A code word only convinces the two people who share it, since either of them could have made the proof. If you save the wrong person's call sign and send them a proven message, they can try guesses at the code word on their own computer. Scrypt makes each guess slow, but a short or common phrase could still fall. A proof is good for 12 hours after sending, so an old message aired again later shows as not proven. Your browser also checks its own clock, so a station that lies about the time can stretch that to about a day and a half at most. If your clock is an hour or more fast, some real proofs can show as not proven too. Proofs are checked once, when a message arrives. They use the sender's own clock, and nothing is sent if that clock and the station's are more than 5 minutes apart.

## Limits

The station airs about five messages a minute, or ten when it's busy, so sending is limited. Each network can send 10 messages in a burst and about 30 an hour. Once 100 messages are waiting, that drops to two an hour, which keeps places for people who haven't sent lately. Past 250 it's two in twelve hours. A large enough flood from many networks at once can still fill the queue and keep new messages out.

New call signs, requests and downloads are limited as well (5 new call signs at once and 20 a day, 150 MB per 10 minutes, enough for about four people catching up on a full day, or two after a very busy one). An IPv6 /64 counts as one network. Blocks of addresses have limits of their own, so renting a lot of them together doesn't help much: an IPv4 /24 gets 16 times one network's share, an IPv6 /48 gets four times and a /32 gets 64 times. People behind one shared address share its limits. The counts are kept in memory by address, for up to a day, and a restart clears them.

Replies still being sent are capped too: 20 MB at once for a network and 150 MB for the whole station. No network can hold more than a quarter of the room that's left, so a few of them can't take it all. Each has 20 seconds to get through. Otherwise a few people asking for the full day and never reading it could fill the station's memory. The cap needs the `tcp_wmem` setting that the compose files make, because Linux otherwise holds megabytes for each slow visitor by itself. It does nothing on Windows. Enough networks holding downloads open together can still use up the station's share and keep everyone else from getting broadcasts.

Sending also costs a short proof of work, well under a second on a PC. It slows a flood down a little. The limits per network do most of the work.

## Requests

The station answers these requests:

| Request | What |
|---|---|
| `GET /api/broadcasts?since=SLOT` | Up to 50 slots after that one, in binary (`src/feed.js`) |
| `GET /api/keys/index` | 16 bytes for each block of the call sign list, which change when the block does |
| `GET /api/keys?block=N` | One block, up to 250 public keys of 1,216 bytes each |
| `POST /api/keys` | Adds a public key |
| `GET /api/days?have=TAG` | Everyone's daily key for today, or 204 if they haven't changed |
| `POST /api/days/challenge`, `/api/days` | Proves you own a call sign, and hands over its next 30 daily keys |
| `POST /api/send` | Queues one packet, with its proof of work in `X-ColdFreq-PoW` |
| `GET /api/names?have=TAG` | The vanity name table, or 204 if it hasn't changed |
| `POST /api/names/status`, `order` | How a payment is going, and an amount to burn |
| `POST /api/names/challenge`, `claim` | Proves you own a call sign, and claims a name for it |
| `GET /api/puzzle` | Today's lock |
| `GET /api/exercise` | This week's exercise and its list of names |
| `POST /api/exercise/clear` | Adds a name, with a proof made from the last answer |

## Where things are

| Where | What |
|---|---|
| `server.js`, `limits.js` | The station: broadcasts, key list, web requests, limits |
| `pages.js` | What another station shows in place of coldfreq.com's own pages |
| `src/crypto.js` | Packet format, call signs, locking and opening |
| `src/day-keys.js` | Daily keys |
| `src/codeword.js`, `src/twoperson.js`, `src/words.js` | Code-word proofs, split messages, freqs locked to five words |
| `names.js`, `burns.js`, `finish-burns.js`, `src/names.js`, `src/signer.js` | Vanity names, the burn and price reader, finishing burns, signed messages |
| `src/vault.js`, `src/pow.js`, `src/feed.js` | Saved data, proof of work, the format slots travel in |
| `src/app.js`, `src/decrypt.worker.js` | The page, and the workers that try packets |
| `src/audio.js`, `src/lock3d.js` | The radio voice and the 3D lock |
| `src/puzzle*.js`, `src/exercise*.js`, `src/daily.js` | The daily lock and weekly exercise |
| `public/`, `extension/`, `tools/`, `deploy/` | Pages, extension files, build tools, Docker and Tor files |
