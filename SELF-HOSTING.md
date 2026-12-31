# Run your own station

Run your own station for a club, CTF team, class or Discord group, with your own daily locks and weekly exercises. Nobody outside the project has reviewed the security.

## 1. Quick start

### On your own PC

```bash
docker compose -f docker-compose.selfhost.yml up -d --build
```

Open `http://localhost:5195`. It shows every daily lock, with Back and Next. Other devices can't use this one, because browsers only allow the encryption over HTTPS or on the same PC.

### For other people, with HTTPS

You need a Linux server with [Docker](https://docs.docker.com/engine/install/), and a web address whose DNS record points to it. Ports 80 and 443 have to be open, and nothing else on the server can be using them.

```bash
git clone https://github.com/RunTimeAdmin/coldfreq-station
cd coldfreq-station
./setup.sh
```

It asks five things: the web address, the station's name, who runs it, how many people share one connection, and whether visitors need a password. Then it starts the station and gets the HTTPS certificate. Run it again to change an answer. It keeps your data.

- **The password** keeps strangers off the page. Everyone uses the same one, with the name `guest`, and it's in `station/password` if you forget it. It isn't part of the encryption, and the browser extension can't get past it. To change it, delete that file, run `./setup.sh` again and answer yes.
- **Updates:** `git pull`, then `docker compose up -d --build`.
- **Switching off:** `docker compose stop`, and `docker compose start` to bring it back.
- **Erasing it:** `docker compose down -v` deletes the messages, the call sign list and the roster for good. Delete the `station` folder too.

### Behind a web server you already have

```bash
HOSTNAMES=station.example.com PROXIES=10.77.78.1 docker compose -f docker-compose.selfhost.yml up -d --build
```

Point Caddy, Nginx or Traefik at `127.0.0.1:5195`. `10.77.78.1` is how your proxy looks from inside the container, so don't change it to `127.0.0.1`. With the wrong address every visitor shares one set of limits. The proxy has to add the visitor's address to `X-Forwarded-For`.

The commands further down are for a station made with `setup.sh`. For the other two, put `-f docker-compose.selfhost.yml` after `docker compose`.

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

Restart the station after steps 3 and 4, since it reads the file when it starts. With Docker, that's `docker compose restart`. Weekend locks come out harder if the start date is set before `make`, so run `start` first if you want that. To change one note later, edit its line, run `node tools/puzzles.mjs redo 3` with its number, then approve it again.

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

### Your station's name and yours

Your station doesn't show coldfreq.com's token, contact address or policies. It has one **About this station** page that says who runs it, what it keeps and what it can see. `setup.sh` asks for your name and contact. Without it, set `STATION_NAME`, `STATION_OWNER` and `STATION_CONTACT` (see [Settings](#7-settings)). The contact can be an email address, an https link or plain words, and everyone who visits can see it.

The page covers what the software does. If you keep backups or logs, or your school, club or country needs a privacy policy, add that to `public/about.html`. ColdFreq isn't meant for anyone under 16, and you can't read or moderate what people send.

### A class or a meetup

People in one room usually share one internet address, and the station limits each address to 5 new call signs and 10 messages every 10 minutes. Tell `setup.sh` how many people that is, or set `SHARED_VISITORS`, or most of a class can't sign up. 100 is the most. There's a [45-minute lesson](docs/class-guide.md) you can follow.

A setting of 30 makes every limit 30 times as high for every address, so one person could crowd out the rest. If the station stays up after the class, set it back to 1.

### Back up the call sign list

The list of public keys is the main thing worth keeping. Broadcasts are gone within a day. Daily keys aren't in the copy, so after a restore, contacts who had one can't be written to until they next unlock.

```bash
docker compose exec -T coldfreq node deploy/keys.js save > keys.bin
```

Put it back with the station stopped. `restore` adds the saved keys to whatever is there:

```bash
docker compose stop
docker compose run --rm -T coldfreq node deploy/keys.js restore < keys.bin
docker compose start
```

A stopped station can't erase old messages. If yours will be off for more than a day, save the keys and run `docker compose down -v`, which deletes the database. Your next certificate then starts from nothing, and there's a limit on how many you can get in a week.

### If you change the code

ColdFreq is under the [AGPL](LICENSE). If you change it and let other people use your station, the page has to offer them your version's source code. The footer links to ours, so point that link in `public/index.html`, `guide.html`, `about.html` and `404.html` at your repository.

## 5. Classroom & Dead-Drop Lab Notes

- Click **LAB** in the header for the live `2,138 B` X-Wing packet breakdown and **Raw wire (2,138 B)** on the receiver to inspect real ciphertext streaming every 30 seconds.
- Use **1-click demo** during live talks or classes to show full X-Wing encapsulation, fixed-size padding, and local decryption in 5 seconds without waiting for a slot.
- **Two-person rule** in Transmit shows a key split between two people.
- To avoid running code from the server on every visit, build and distribute the browser extension (`STATION=https://your-domain npm run build:extension`, with the same `STATION_` settings).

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
| `SHARED_VISITORS` | `1` | Multiplies every limit, up to 100, for a station whose visitors share one address, as they do over Tor or in a classroom |
| `STATION_NAME` | `ColdFreq` | The name at the top of the page, up to 24 characters |
| `STATION_OWNER` | none | Who runs it, shown on the About page |
| `STATION_CONTACT` | none | How to reach them: an email address, an https link or plain words |

Behind a proxy, set `PROXIES`, or every visitor looks like the proxy and shares one set of limits. The station prints a warning when that happens. The proxy has to add the visitor's address to `X-Forwarded-For`.
