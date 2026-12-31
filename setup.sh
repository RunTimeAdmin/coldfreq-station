#!/usr/bin/env bash
# Sets up a public station with HTTPS on a Linux server that has Docker. Run it again to change an answer. Nothing on the station is lost.
# What you type goes in station/, which stays on this server.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
export LC_ALL="${LC_ALL:-C.UTF-8}"

stop() { printf '\n%s\n' "$1" >&2; exit 1; }
saved() { [ ! -f station/settings.env ] || sed -n "s/^$1='\(.*\)'\$/\1/p" station/settings.env | sed "s/\\\\'/'/g"; }
quoted() { printf "%s='%s'\n" "$1" "$(printf %s "$2" | sed "s/'/\\\\'/g")"; }
# ask QUESTION MAX USUAL: prints the answer, or the usual one if they just press Enter.
ask() {
  local answer
  while :; do
    read -r -p "$1${3:+ [$3]}: " answer || stop 'Stopped before the last question. Nothing changed.'
    answer="${answer#"${answer%%[![:space:]]*}"}"; answer="${answer%"${answer##*[![:space:]]}"}"
    answer="${answer:-$3}"
    if [ -z "$answer" ]; then echo '  This one needs an answer.' >&2
    elif [ "${#answer}" -gt "$2" ]; then echo "  That's too long. It can be $2 characters." >&2
    elif [[ "$answer" == *\\* || "$answer" == *[[:cntrl:]]* ]]; then echo "  Leave out backslashes and special keys." >&2
    else printf %s "$answer"; return; fi
  done
}

[ "$(uname -s)" = Linux ] || stop 'This needs a Linux server. To try a station on your own PC, see SELF-HOSTING.md.'
docker info >/dev/null 2>&1 || stop "Can't reach Docker. Install it from docs.docker.com/engine/install, or run this with sudo."
version="$(docker compose version --short 2>/dev/null || true)"; version="${version#v}"
[ "$(printf '%s\n2.24.0\n' "${version:-0}" | sort -V | head -n 1)" = 2.24.0 ] || stop 'This needs Docker Compose 2.24 or newer.'
# Compose takes these from .env or the shell before it takes them from station/settings.env.
unset HOSTNAMES PROXIES PORT BIND SHARED_VISITORS STATION_NAME STATION_OWNER STATION_CONTACT
if grep -qsE '^[[:space:]]*(export[[:space:]]+)?(HOSTNAMES|PROXIES|PORT|BIND|SHARED_VISITORS|STATION_NAME|STATION_OWNER|STATION_CONTACT)[[:space:]]*[=:]' .env; then
  stop 'The .env file here has station settings that would win over your answers. Take them out, then run this again.'
fi

echo 'Setting up a ColdFreq station. Press Enter to keep an answer shown in [brackets].'
echo
while :; do
  host="$(ask '1. The station'"'"'s web address, such as station.example.com' 253 "$(saved HOSTNAMES)")"
  host="$(printf %s "$host" | tr '[:upper:]' '[:lower:]' | sed -E 's#^https?://##; s#/.*$##')"
  if [ "$host" = coldfreq.com ]; then echo "  That one's ours. Use your own." >&2
  elif [[ "$host" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]*[a-z0-9])$ ]]; then break
  else echo '  That needs to be a name like station.example.com, not a number or a port.' >&2; fi
done
name="$(ask '2. What the station is called' 24 "$(saved STATION_NAME)")"
owner="$(ask '3. Who runs it' 80 "$(saved STATION_OWNER)")"
contact="$(ask '   How to reach them (everyone who visits can see this)' 200 "$(saved STATION_CONTACT)")"
people="$(saved SHARED_VISITORS)"
while :; do
  people="$(ask '4. How many people will use it from one place at once, up to 100' 3 "${people:-1}")"
  if [[ "$people" =~ ^[1-9][0-9]?$|^100$ ]]; then break; fi
  echo '  That needs to be a number from 1 to 100.' >&2; people=''
done
was=no; [ ! -f station/password ] || was=yes
while :; do
  door="$(ask '5. Ask visitors for a password, yes or no' 3 "$was")"
  case "$door" in [Yy]|[Yy][Ee][Ss]) door=yes; break ;; [Nn]|[Nn][Oo]) door=no; break ;; esac
done
echo

# Something else on these ports would keep ours from starting.
if [ -z "$([ ! -f station/settings.env ] || docker compose ps -q --status running https 2>/dev/null)" ] && command -v ss >/dev/null; then
  for busy in 80 443; do
    [ -z "$(ss -Hltn "sport = :$busy")" ] || stop "Another program is already using port $busy, probably a web server. Stop it first, or put the station behind it by hand (SELF-HOSTING.md). Nothing changed."
  done
fi

port="$(saved PORT)"; port="${port:-5195}"
mkdir -p station
chmod 700 station
( umask 077
  { echo '# Written by setup.sh. Run it again to change these.'
    quoted HOSTNAMES "$host"; quoted PROXIES 10.77.78.1; quoted PORT "$port"
    quoted STATION_NAME "$name"; quoted STATION_OWNER "$owner"; quoted STATION_CONTACT "$contact"; quoted SHARED_VISITORS "$people"
  } > station/settings.new
  mv station/settings.new station/settings.env
  # 12 random characters, without the ones people mix up. Kept in a file so you can look it up again.
  if [ "$door" = yes ] && [ ! -s station/password ]; then
    letters="$(LC_ALL=C tr -dc 'abcdefghjkmnpqrstuvwxyz23456789' < <(head -c 4096 /dev/urandom))"
    echo "${letters:0:4}-${letters:4:4}-${letters:8:4}" > station/password
  fi
)
lock=''
if [ "$door" = yes ]; then
  # Compared as it is, with no slow hash. Caddy's own password check takes a second of work per wrong guess, so strangers could tie up the server.
  key="$(printf 'guest:%s' "$(cat station/password)" | base64 | tr -d '\n')"
  lock="
	@stranger not header Authorization \"Basic $key\"
	header @stranger WWW-Authenticate \"Basic realm=station\"
	respond @stranger 401"
else
  rm -f station/password
fi
# Caddy gets the certificate by itself, and renews it. Its file is readable by all so it can open it, but the folder isn't.
cat > station/Caddyfile <<END
# Written by setup.sh. Run it again to change this.
{
	admin off
}
$host {
	header Strict-Transport-Security max-age=31536000$lock
	reverse_proxy 127.0.0.1:$port
}
END
chmod 644 station/Caddyfile

echo 'Building and starting it. The first time takes a few minutes.'
docker compose up -d --build --force-recreate --quiet-pull || stop "It didn't start. The lines above say why."

echo "Waiting for https://$host to answer..."
if why="$(docker compose exec -T coldfreq node -e '
  const [host] = process.argv.slice(1), end = Date.now() + 90_000;
  let why;
  do {
    try {
      const { status } = await fetch(`https://${host}/`, { signal: AbortSignal.timeout(10_000) });
      if (status === 200 || status === 401) process.exit(0);
      why = `it answered with error ${status}`;
    } catch (err) { why = err.cause?.code ?? err.name; }
    await new Promise((r) => setTimeout(r, 3000));
  } while (Date.now() < end);
  console.log(why);
  process.exit(1);
' --input-type=module "$host")"; then
  echo
  echo "On the air at https://$host"
else
  echo
  echo "The station is running, but https://$host didn't answer from here ($why). Try it on your phone first. If it doesn't open there:"
  echo "  1. The address has to point to this server. Check its DNS record. A new one can take an hour."
  echo '  2. Ports 80 and 443 have to be open, in this server'"'"'s firewall and at your hosting company.'
  echo '  3. "docker compose logs https" says what went wrong with the certificate.'
  echo 'It keeps trying by itself, so you may not need to run this again.'
fi
if [ "$door" = yes ]; then
  echo "Visitors sign in as guest with the password $(cat station/password)"
fi
echo 'SELF-HOSTING.md covers updates, backups and how to erase the station.'
