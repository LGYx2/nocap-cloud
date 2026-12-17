#!/bin/sh
# Installs Nocap Cloud on this machine with the real installer, uses it like a person would, and
# checks the walls between the parts. CI runs it on a throwaway machine. Do not run it on yours:
# it installs a VPN, starts containers and leaves them there.
#
# Needs the image ghcr.io/lgyx2/nocap:ci, built from this repository.

set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
URL="http://127.0.0.1:3000"
ORIGIN="http://127.0.0.1:3000"
JAR=$(mktemp)
PASSWORD="smoke-test-$(od -An -tx1 -N8 /dev/urandom | tr -d ' \n')"
ENV_FILE=/opt/nocapcloud/.env

step() { printf '\n--- %s\n' "$1"; }
ok() { printf 'ok   %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1" >&2; exit 1; }
# Checks go on after a failure, so one run shows everything that is wrong. Steps that the rest
# needs use fail, which stops.
FAILED=0
wrong() { printf 'FAIL %s\n' "$1"; FAILED=$((FAILED + 1)); }
must() {
  what="$1"; shift
  if out=$("$@" 2>&1); then ok "$what"; else wrong "$what"; printf '%s\n' "$out" | tail -n 3 | cut -c1-300; fi
}
must_not() { what="$1"; shift; if "$@" >/dev/null 2>&1; then wrong "$what"; else ok "$what"; fi; }

call() {
  method="$1"; path="$2"; body="${3:-}"
  if [ -n "$body" ]; then
    curl -sS --fail-with-body -b "$JAR" -c "$JAR" -X "$method" -H "origin: $ORIGIN" \
      -H 'content-type: application/json' -d "$body" "$URL$path"
  else
    curl -sS --fail-with-body -b "$JAR" -c "$JAR" -X "$method" -H "origin: $ORIGIN" "$URL$path"
  fi
}
confirm() { call POST /api/auth/confirm "{\"password\":\"$PASSWORD\"}" >/dev/null; }
setting() { sed -n "s/^$1=//p" "$ENV_FILE" | tr -d "'"; }

wait_for() { # <what> <seconds> <command...>
  what="$1"; left="$2"; shift 2
  until "$@" >/dev/null 2>&1; do
    left=$((left - 2))
    [ "$left" -gt 0 ] || { wrong "$what"; return 0; }
    sleep 2
  done
  ok "$what"
}

# ---------------------------------------------------------------- install
step "Install"
NOCAP_LOCAL_FILES="$HERE" NOCAP_SKIP_OS_CHECK=1 sh "$HERE/install.sh" --version ci > /tmp/install.log 2>&1 \
  || { cat /tmp/install.log; fail "the installer"; }
# Not the whole output: it holds this machine's VPN keys and setup code.
grep -E '==>|warning|error' /tmp/install.log || true
ok "installed, access: $(setting NOCAP_ACCESS)"
[ "$(setting NOCAP_ACCESS)" = "vpn" ] || fail "the VPN is the default"

step "Who can reach the panel"
host_ip=$(hostname -I | awk '{print $1}')
must "this server" curl -fsS --max-time 5 "$URL/api/health"
on_vpn_address() { docker port nocap | grep -q '10\.86\.0\.1:3000'; }
must "it listens on the VPN address" on_vpn_address
must_not "port 3000 is closed on the public address" curl -fsS --max-time 5 "http://$host_ip:3000/api/health"
two_devices() { [ "$(nocap vpn list | wc -l)" -eq 2 ]; }
must "two devices were added" two_devices
must "a device can be added" nocap vpn add laptop text
must "a device can be removed" nocap vpn remove laptop
must "two devices are left" two_devices

# A VPN device, in a network namespace of its own with one cable to this server.
step "A device on the VPN"
nocap vpn add probe text > /tmp/probe.txt
probe_address=$(sed -n 's/^Address = //p' /tmp/probe.txt)
sed -n '/^\[Interface\]/,/^AllowedIPs/p' /tmp/probe.txt | grep -v '^Address' \
  | sed 's/^Endpoint = .*/Endpoint = 10.99.0.1:51820/' > /etc/wireguard/probe.conf
ip netns add probe
ip link add probe0 type veth peer name probe1
ip link set probe1 netns probe
ip addr add 10.99.0.1/24 dev probe0 && ip link set probe0 up
ip -n probe addr add 10.99.0.2/24 dev probe1
ip -n probe link set probe1 up
must_not "without the VPN, a neighbour cannot reach the panel" sh -c \
  'ip -n probe route replace 10.86.0.1/32 via 10.99.0.1 && ip netns exec probe curl -fsS --max-time 5 http://10.86.0.1:3000/api/health'
ip -n probe route del 10.86.0.1/32
ip -n probe link add wg0 type wireguard
ip netns exec probe wg setconf wg0 /etc/wireguard/probe.conf
ip -n probe addr add "$probe_address" dev wg0
ip -n probe link set wg0 up
ip -n probe route add 10.86.0.1/32 dev wg0
must "with the VPN, it opens" ip netns exec probe curl -fsS --max-time 10 http://10.86.0.1:3000/api/health
nocap vpn remove probe >/dev/null
must_not "a removed device is out" ip netns exec probe curl -fsS --max-time 5 http://10.86.0.1:3000/api/health
rm -f /tmp/probe.txt /etc/wireguard/probe.conf

# ---------------------------------------------------------------- use it
step "Set up and deploy"
must_not "setup needs the code" call POST /api/setup \
  "{\"name\":\"Smoke\",\"email\":\"smoke@example.com\",\"password\":\"$PASSWORD\",\"code\":\"wrong\"}"
must "setup with the code" call POST /api/setup \
  "{\"name\":\"Smoke\",\"email\":\"smoke@example.com\",\"password\":\"$PASSWORD\",\"code\":\"$(setting NOCAP_SETUP_CODE)\"}"

first() { sed -n 's/^[^{]*{"[a-z]*":{"id":"\([^"]*\)".*/\1/p'; }
new_project() { call POST /api/projects "{\"name\":\"$1\"}" | first; }
new_app() { # <project> <name> <image> <port>
  call POST "/api/projects/$1/applications" \
    "{\"source\":\"image\",\"name\":\"$2\",\"image\":\"$3\",\"port\":$4}" | first
}
container() { docker ps --filter "label=nocap.app=$1" --format '{{.Names}}' | head -n 1; }
deployed() { call GET "/api/applications/$1" | grep -q '"status":"running"'; }
short() { printf '%s' "$1" | cut -c1-8; }

one=$(new_project one); two=$(new_project two)
[ -n "$one" ] && [ -n "$two" ] || fail "projects"
web=$(new_app "$one" web nginx:alpine 80)
other=$(new_app "$two" other nginx:alpine 80)
[ -n "$web" ] && [ -n "$other" ] || fail "apps"
call PATCH "/api/applications/$web" '{"memoryMb":128,"cpus":0.5,"releaseCommand":"echo released"}' >/dev/null
call POST "/api/applications/$web/domains" '{"hostname":"smoke.example.com"}' >/dev/null
call POST "/api/applications/$web/deploy" >/dev/null
call POST "/api/applications/$other/deploy" >/dev/null
wait_for "an app from an image, with a release command" 120 deployed "$web"
wait_for "an app in another project" 120 deployed "$other"
web_c=$(container "$web"); other_c=$(container "$other")

confirm
db=$(call POST "/api/projects/$one/databases" '{"name":"data","engine":"postgres"}' | first)
[ -n "$db" ] || fail "a database"
wait_for "a database" 150 sh -c "docker ps --filter label=nocap.database=$db --format '{{.Names}}' | grep -q ."
must "logs" sh -c "curl -fsS -b '$JAR' '$URL/api/applications/$web/logs' | grep -q nginx"
must "Traefik finds the app" sh -c \
  "curl -sk --resolve smoke.example.com:443:127.0.0.1 https://smoke.example.com | grep -q 'Welcome to nginx'"
# Like a browser: requests from curl and other bots are left out of the pages that people opened.
curl -sk -A 'Mozilla/5.0 (Nocap smoke test)' --resolve smoke.example.com:443:127.0.0.1 -o /dev/null \
  'https://smoke.example.com/?key=private' || true
counted() { call GET /api/monitoring/traffic | grep -q 'smoke\.example\.com/'; }
wait_for "requests are counted" 150 counted
must_not "visitor addresses and what comes after the ? are not written down" sh -c \
  "docker logs nocap-traefik 2>&1 | grep -E 'ClientHost|ClientAddr|key=private'"
must_not "the panel is not on the public ports" sh -c \
  "curl -sk -H 'Host: nocap.invalid' https://127.0.0.1/api/health | grep -q '\"status\"'"

step "Domains change without a new deploy"
opens() { curl -sk --max-time 5 --resolve "$1:443:127.0.0.1" "https://$1/" | grep -q 'Welcome to nginx'; }
closed() { ! opens "$1"; }
later=$(call POST "/api/applications/$web/domains" '{"hostname":"later.example.com","www":true}' | first)
[ -n "$later" ] || fail "a second domain"
wait_for "a new domain opens the app" 20 opens later.example.com
redirects() {
  curl -skI --resolve www.later.example.com:443:127.0.0.1 'https://www.later.example.com/a?b=c' \
    | grep -qi '^location: https://later.example.com/a?b=c'
}
wait_for "www redirects and keeps the path" 20 redirects
call DELETE "/api/domains/$later" >/dev/null
wait_for "a removed domain is closed" 20 closed later.example.com
must "the other domain still works" opens smoke.example.com
# Someone visits all the time while a new version takes over.
rm -f /tmp/missed /tmp/visits-done
( while [ ! -f /tmp/visits-done ]; do opens smoke.example.com || echo x >> /tmp/missed; sleep 0.2; done ) &
visits=$!
call POST "/api/applications/$web/deploy" >/dev/null
replaced() {
  now=$(container "$web")
  [ -n "$now" ] && [ "$now" != "$web_c" ] \
    && [ "$(docker ps -q --filter "label=nocap.app=$web" | wc -l)" -eq 1 ]
}
wait_for "a new version takes over" 120 replaced
touch /tmp/visits-done
wait "$visits" || true
must "no visit failed meanwhile" test ! -s /tmp/missed
web_c=$(container "$web")

step "Builds go through the guard"
rm -rf /tmp/build && mkdir /tmp/build
printf 'FROM nginx:alpine\nRUN echo built > /built\n' > /tmp/build/Dockerfile
docker cp /tmp/build nocap:/tmp/build >/dev/null
must "docker build" docker exec nocap docker build --progress plain -t nocap-smoke /tmp/build

# ---------------------------------------------------------------- walls
step "Walls between projects"
must "the app reaches its own project's database" sh -c \
  "docker exec '$web_c' sh -c 'for i in 1 2 3 4 5 6 7 8 9 10; do nc -z -w 3 nocap-db-$(short "$db") 5432 && exit 0; sleep 2; done; exit 1'"
must_not "not from another project" docker exec "$other_c" nc -z -w 3 "nocap-db-$(short "$db")" 5432
other_ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$other_c")
must_not "nor by address" docker exec "$web_c" nc -z -w 3 "$other_ip" 80
must_not "apps do not reach the panel's database" docker exec "$web_c" nc -z -w 3 nocap-postgres 5432
must_not "apps do not reach the panel" docker exec "$web_c" wget -q -T 5 -O - http://nocap:3000/api/health
must_not "nor on the VPN address" docker exec "$web_c" wget -q -T 5 -O - http://10.86.0.1:3000/api/health
must "apps reach the internet" docker exec "$web_c" wget -q -T 15 -O /dev/null https://example.com

step "Limits"
limits=$(docker inspect -f '{{.HostConfig.Memory}} {{.HostConfig.NanoCpus}} {{.HostConfig.PidsLimit}} {{.HostConfig.SecurityOpt}} {{.HostConfig.CapDrop}}' "$web_c")
echo "$limits"
case "$limits" in
  "134217728 500000000 4096 [no-new-privileges:true] "*NET_RAW*) ok "memory, CPU, processes and rights" ;;
  *) wrong "memory, CPU, processes and rights" ;;
esac

step "What someone inside the panel could do to Docker"
inside() { docker exec nocap docker "$@"; }
net="nocapcloud-$(short "$one")"
refused() { # <what> <docker arguments...>: the guard must be the one that says no
  what="$1"; shift
  if out=$(docker exec nocap docker "$@" 2>&1); then wrong "$what"
  elif printf '%s' "$out" | grep -q "guard refused"; then ok "$what"
  else wrong "$what: refused by something else"; printf '%s\n' "$out" | tail -n 3; fi
}
refused "no privileged container" run --rm --name nocap-aaaaaaaa --label nocap.app=x --network "$net" --privileged nginx:alpine true
refused "no folder of the server" run --rm --name nocap-aaaaaaaa --label nocap.app=x --network "$net" -v /:/host nginx:alpine true
refused "no panel data volume" run --rm --name nocap-aaaaaaaa --label nocap.app=x --network "$net" -v nocapcloud_postgres-data:/d nginx:alpine true
refused "no server network" run --rm --name nocap-aaaaaaaa --label nocap.app=x --network host nginx:alpine true
refused "no commands inside Postgres" exec nocap-postgres true
refused "no commands inside the guard" exec nocap-guard true
refused "no stopping the guard" stop nocap-guard
refused "no reading Postgres logs" logs nocap-postgres
refused "no copying files out" cp nocap-postgres:/etc/passwd /tmp/x
must "but listing works" inside ps
must_not "Postgres' password is hidden" sh -c \
  "docker exec nocap docker container inspect nocap-postgres | grep -q POSTGRES_PASSWORD"
must_not "Traefik's socket only reads" docker run --rm --network none \
  -v nocapcloud_guard-proxy:/s ghcr.io/lgyx2/nocap:ci docker -H unix:///s/docker.sock rm -f "$web_c"
must "the guard has no network" sh -c \
  "[ \"\$(docker inspect -f '{{.HostConfig.NetworkMode}}' nocap-guard)\" = none ]"

step "Delete a project"
gone="nocapcloud-$(short "$two")"
must "its network is there before" docker network inspect "$gone"
confirm
must "delete it" call DELETE "/api/projects/$two"
must_not "its network is gone" docker network inspect "$gone"
must_not "its app is gone" docker inspect "$other_c"

# ---------------------------------------------------------------- changing it
step "Other ways in"
nocap webhooks hooks.example.com >/dev/null 2>&1 || fail "nocap webhooks"
wait_for "the panel is back" 90 curl -fsS "$URL/api/health"
hooks_open() {
  curl -sk --resolve hooks.example.com:443:127.0.0.1 -X POST \
    https://hooks.example.com/api/hooks/deploy/wrong | grep -q '"error"'
}
wait_for "webhooks answer on their address" 60 hooks_open
must_not "and nothing else does" sh -c \
  "curl -sk --resolve hooks.example.com:443:127.0.0.1 https://hooks.example.com/api/health | grep -q '\"status\"'"
must "apps still answer after the restart" sh -c \
  "for i in 1 2 3 4 5 6 7 8 9 10; do curl -sk --resolve smoke.example.com:443:127.0.0.1 https://smoke.example.com | grep -q 'Welcome to nginx' && exit 0; sleep 3; done; exit 1"
nocap access public panel.example.com >/dev/null 2>&1 || fail "nocap access public"
panel_open() { curl -sk --resolve panel.example.com:443:127.0.0.1 https://panel.example.com/api/health | grep -q '"status"'; }
wait_for "public mode" 90 panel_open
nocap access ssh >/dev/null 2>&1 || fail "nocap access ssh"
wait_for "SSH mode still answers on localhost" 90 curl -fsS "$URL/api/health"
must_not "and not on the VPN address" on_vpn_address
must_not "and not in public" panel_open
must "the way back in" sh -c "nocap reset-access | grep -q Password"
rm -f "$JAR"

step "Updates"
projects() { docker exec nocap-postgres psql -U nocap -At -c 'select name from projects order by name' | tr '\n' ' '; }
add_project() { docker exec nocap-postgres psql -U nocap -q -c "insert into projects (name) values ('$1')"; }
next() { # <version>: installs it, the way "nocap update" does
  NOCAP_LOCAL_FILES="$HERE" NOCAP_SKIP_OS_CHECK=1 NOCAP_START_TRIES="${2:-60}" \
    sh "$HERE/install.sh" --version "$1" > /tmp/update.log 2>&1
}
version_is() { curl -fsS "$URL/api/health" | grep -q "\"version\":\"$1\""; }
printf 'FROM ghcr.io/lgyx2/nocap:ci\nENV NOCAP_VERSION=ci2\n' | docker build -q -t ghcr.io/lgyx2/nocap:ci2 - >/dev/null
printf 'FROM ghcr.io/lgyx2/nocap:ci\nENV NOCAP_VERSION=broken\nCMD ["false"]\n' \
  | docker build -q -t ghcr.io/lgyx2/nocap:broken - >/dev/null

if next broken 5; then fail "a broken version must not count as installed"; fi
grep -E '==>|warning|error' /tmp/update.log || true
must "a broken version is undone by itself" version_is ci
only_one() { found=$(projects); echo "$found"; [ "$found" = "one " ]; }
must "with its data" only_one
next ci2 || { cat /tmp/update.log; fail "an update"; }
must "an update" version_is ci2
must "a backup was made" sh -c 'ls /opt/nocapcloud/backups/*-ci.dump'
add_project later
must "going back" nocap rollback --yes
must "to the old version" version_is ci
must "and the data from then" only_one
must "the app ran through all of it" sh -c "[ \"\$(docker inspect -f '{{.RestartCount}} {{.State.Running}}' '$web_c')\" = '0 true' ]"

step "A release that is not signed"
rm -rf /tmp/fake && mkdir -p /tmp/fake/v9.9.9
cp "$HERE/install.sh" "$HERE/nocap.sh" "$HERE/docker-compose.yml" /tmp/fake/v9.9.9/
(cd /tmp/fake/v9.9.9 && sha256sum install.sh nocap.sh docker-compose.yml > SHA256SUMS)
echo '{}' > /tmp/fake/v9.9.9/SHA256SUMS.sigstore.json
python3 -m http.server 8099 --bind 127.0.0.1 --directory /tmp/fake >/dev/null 2>&1 &
server=$!
sleep 1
refuses_unsigned() {
  if NOCAP_RELEASES_URL=http://127.0.0.1:8099 NOCAP_SKIP_OS_CHECK=1 \
    sh "$HERE/install.sh" --version v9.9.9 > /tmp/fake.log 2>&1; then return 1; fi
  cat /tmp/fake.log
  grep -q 'The signature of v9.9.9 is not valid' /tmp/fake.log
}
must "is refused" refuses_unsigned
kill "$server"
must "and nothing changed" version_is ci

[ "$FAILED" -eq 0 ] || fail "$FAILED checks"
printf '\nEverything works.\n'
