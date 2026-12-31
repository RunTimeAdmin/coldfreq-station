# Run your own station

Run your own station for a club, CTF team, class or Discord group, with your own daily locks and weekly exercises. Nobody outside the project has reviewed the security.

## 1. Quick Start (Docker)

```bash
# On this PC only (shows every daily lock, with Back and Next). Other devices need the public setup, with HTTPS:
docker compose -f docker-compose.selfhost.yml up -d --build

# Public, behind a reverse proxy on the same machine (Caddy, Nginx, Traefik):
HOSTNAMES=coldfreq.example.com PROXIES=10.77.78.1 docker compose -f docker-compose.selfhost.yml up -d --build
```

`10.77.78.1` is how your proxy looks from inside the container, so don't change it to `127.0.0.1`. With the wrong address every visitor shares one set of limits. The proxy has to add the visitor's address to `X-Forwarded-For`.

The `./puzzles` directory is mounted read-only into the container, so you can edit daily locks or weekly exercises and restart the container without rebuilding the image.

## 2. Quick Start (Node 22.13+)

```bash
npm ci
PORT=5196 npm start
```

Open `http://localhost:5196`.

## 3. Customize Your Daily 3D Locks

The tools need Node 22.13 or newer and one run of `npm ci` in this folder, even if your station runs in Docker.

1. Put one unlocked note per line in `puzzles/notes.txt` (clues, CTF flags, club announcements, or chapter prompts).
2. Delete `puzzles/puzzles.json`, which holds the three sample locks that came with the project. `make` only adds locks for new lines, so without this yours never replace them.
3. Make a lock for each line. `make` prints how many there are:

```bash
node tools/puzzles.mjs make
```

4. Solve them on the page, then approve the ones you want by number and pick the UTC day lock 1 goes up. A lock that isn't approved leaves its day empty:

```bash
node tools/puzzles.mjs approve 1 2 3 4 5
node tools/puzzles.mjs start 2027-02-01
```

Restart the station after steps 3 and 4, since it reads the file when it starts. With Docker, that's `docker compose -f docker-compose.selfhost.yml restart`. Weekend locks come out harder if the start date is set before `make`, so run `start` first if you want that. To change one note later, edit its line, run `node tools/puzzles.mjs redo 3` with its number, then approve it again.

Without `HOSTNAMES` set, all locks appear with `Back` and `Next` controls for previewing. With `HOSTNAMES` set, only the approved lock for the current UTC day is served.

## 4. Customize Your Weekly Command Exercises

Replace the sample in `tools/build-exercises.mjs` with your own 3-stage cipher drill and run:

```bash
node tools/build-exercises.mjs
npm test
```

One airs a week, counted from the start date you gave the locks.

- Answers don't appear in the page's data, but short answers can be guessed by a script. Don't guard anything real with them.
- The public operator roster (`POST /api/exercise/clear`) accepts only disposable handles (2 to 24 characters) with a proof made from the last answer. Names aren't checked first. `node deploy/roster.js remove EX-01 NAME`, run in the container, takes one off.

### Your own privacy, terms and contact pages

`public/privacy.html`, `terms.html`, `contact.html` and `token.html` describe coldfreq.com. Rewrite them for your station before letting anyone in: your name, contact address, server location, host and backups. The token is ours, not your station's, so take out `token.html`, its links and the token part of the terms. Change or remove the X link at the bottom of every page too. The `og:` lines in `public/index.html`, `public/sitemap.xml` and the last line of `public/robots.txt` need your address too.

### Back up the call sign list

The list of public keys is the main thing worth keeping. Broadcasts are gone within a day. Daily keys aren't in the copy, so after a restore, contacts who had one can't be written to until they next unlock.

```bash
docker compose -f docker-compose.selfhost.yml exec -T coldfreq node deploy/keys.js save > keys.bin
```

Put it back with the station stopped. `restore` adds the saved keys to whatever is there:

```bash
docker compose -f docker-compose.selfhost.yml stop
docker compose -f docker-compose.selfhost.yml run --rm -T coldfreq node deploy/keys.js restore < keys.bin
docker compose -f docker-compose.selfhost.yml start
```

A stopped station can't erase old messages. If yours will be off for more than a day, save the keys and run `docker compose -f docker-compose.selfhost.yml down -v`, which deletes the database.

### If you change the code

ColdFreq is under the [AGPL](LICENSE). If you change it and let other people use your station, the page has to offer them your version's source code. A link in the footer to your repository does that.

## 5. Classroom & Dead-Drop Lab Notes

- Click **LAB** in the header for the live `2,138 B` X-Wing packet breakdown and **Raw wire (2,138 B)** on the receiver to inspect real ciphertext streaming every 30 seconds.
- Use **1-click demo** during live talks or classes to show full X-Wing encapsulation, fixed-size padding, and local decryption in 5 seconds without waiting for a slot.
- **Two-person rule** in Transmit shows a key split between two people.
- To avoid running code from the server on every visit, build and distribute the browser extension (`STATION=https://your-domain npm run build:extension`).

## 6. Tor onion service

Visitors using Tor Browser reach the station without showing it their internet address. They all look like one visitor to the station, so they share its limits. `SHARED_VISITORS` (20 in this file) multiplies every limit to make room. That also lets one person use up everyone's share, or slowly push everyone off the call sign list by adding new ones, so keep this for small groups and swap full invite links.

```bash
docker compose -f deploy/tor/docker-compose.tor.yml up -d --build
# Read your generated .onion hostname:
docker compose -f deploy/tor/docker-compose.tor.yml exec tor cat /var/lib/tor/coldfreq_onion/hostname
# Restart with ONION_HOST set to that address:
ONION_HOST="<your-address>.onion" docker compose -f deploy/tor/docker-compose.tor.yml up -d
```

## 7. Settings

The station reads these environment variables when it starts.

| Name | Usual | What it sets |
|---|---|---|
| `PORT` | `5195` | The port |
| `LISTEN` | `127.0.0.1` | The address it listens on |
| `HOSTNAMES` | none | Public names it answers to, separated by commas. Without one the page shows every lock, for checking. |
| `PROXIES` | none | Addresses or ranges of your own proxies, separated by commas |
| `POW_BITS` | `15` | Proof of work for each message, from 0 to 20 |
| `GAMES` | `puzzles` | The folder with your locks and exercises. The lock tool and the tests use it too. With Docker, change the two `puzzles` mounts instead. |
| `SHARED_VISITORS` | `1` | Multiplies every limit, up to 100, for a station whose visitors share one address, as they do over Tor |

Behind a proxy, set `PROXIES`, or every visitor looks like the proxy and shares one set of limits. The station prints a warning when that happens. The proxy has to add the visitor's address to `X-Forwarded-For`.
