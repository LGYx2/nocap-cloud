#!/bin/sh
# The "nocap" command on the server. install.sh puts it in /usr/local/bin/nocap.
#
# It decides how the panel can be reached. The panel itself cannot change this: it has no rights
# on the server's network, so someone who breaks into the panel cannot open it to the internet.

set -eu

INSTALL_DIR="${NOCAP_DIR:-/opt/nocapcloud}"
ENV_FILE="$INSTALL_DIR/.env"
PANEL="http://127.0.0.1:3000"

WG_IF="nocap0"
WG_CONF="/etc/wireguard/$WG_IF.conf"
WG_NET="10.86.0"
WG_PORT="51820"
SYSCTL_FILE="/etc/sysctl.d/90-nocap.conf"

if [ -t 1 ]; then
  BOLD="$(printf '\033[1m')"; BLUE="$(printf '\033[38;5;63m')"; RED="$(printf '\033[31m')"
  YELLOW="$(printf '\033[33m')"; RESET="$(printf '\033[0m')"
else
  BOLD=""; BLUE=""; RED=""; YELLOW=""; RESET=""
fi
info() { printf '%s==>%s %s\n' "$BLUE" "$RESET" "$1"; }
warn() { printf '%swarning:%s %s\n' "$YELLOW" "$RESET" "$1" >&2; }
fatal() { printf '%serror:%s %s\n' "$RED" "$RESET" "$1" >&2; exit 1; }
title() { printf '\n%s%s%s\n\n' "$BOLD" "$1" "$RESET"; }

usage() {
  cat <<'EOF'
Nocap Cloud on this server

  nocap guide                     How to open the panel, step by step
  nocap access vpn                Only devices on the VPN reach the panel (default)
  nocap access ssh                Only an SSH tunnel reaches the panel
  nocap access public <domain>    Anyone can open the sign-in page, over HTTPS
  nocap access public auto        The same, on an automatic address (sslip.io)
  nocap vpn add <name>            Add a phone or computer, and show its QR code
  nocap vpn list                  Devices on the VPN
  nocap vpn remove <name>         Remove a device, for example a lost phone
  nocap webhooks <domain>|auto    Let GitHub, GitLab and CI reach only the webhooks
  nocap webhooks off              Close them again
  nocap update                    Install the latest version, after a backup
  nocap rollback                  Go back to the version and data from before the last update
  nocap reset-access              Locked out: new password, and clear passkeys and codes
EOF
}

compose() { docker compose --project-directory "$INSTALL_DIR" "$@"; }

# ---------------------------------------------------------------- settings file
env_get() { sed -n "s/^$1=//p" "$ENV_FILE" | head -n 1 | sed "s/^'//; s/'\$//"; }

env_set() {
  tmp="$ENV_FILE.tmp"
  (umask 077; grep -v "^$1=" "$ENV_FILE" > "$tmp" || true)
  # Single quotes: docker compose then takes the value as it is.
  [ -z "$2" ] || printf "%s='%s'\n" "$1" "$2" >> "$tmp"
  mv "$tmp" "$ENV_FILE"
}

server_ip() {
  ip=$(env_get NOCAP_SERVER_IP)
  if [ -z "$ip" ]; then
    ip=$(curl -fsS -4 --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')
    env_set NOCAP_SERVER_IP "$ip"
  fi
  printf '%s' "$ip"
}

# Turns "auto" into an address that points to this server, and checks any other one.
pick_domain() {
  ip=$(server_ip)
  if [ "$1" = "auto" ]; then
    case "$ip" in
      *:*) fatal "An automatic address needs an IPv4 address. Use your own domain." ;;
    esac
    printf 'nocap.%s.sslip.io' "$(printf '%s' "$ip" | tr . -)"
    return
  fi
  domain=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
  printf '%s' "$domain" | grep -Eq '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$' \
    || fatal "\"$1\" is not a domain. Use something like panel.example.com"
  found=$(getent ahostsv4 "$domain" | awk 'NR == 1 {print $1}' || true)
  if [ "$found" != "$ip" ]; then
    warn "$domain points to ${found:-nothing} and not to this server. In your DNS, add: A  $domain  $ip"
  fi
  printf '%s' "$domain"
}

# Works out what Traefik shows to the internet, from the saved choices.
apply() {
  domain=$(env_get NOCAP_DOMAIN)
  hooks=$(env_get NOCAP_HOOKS_DOMAIN)
  if [ -n "$domain" ]; then
    env_set NOCAP_PUBLIC true
    env_set NOCAP_PUBLIC_RULE "Host(\`$domain\`)"
  elif [ -n "$hooks" ]; then
    env_set NOCAP_PUBLIC true
    env_set NOCAP_PUBLIC_RULE \
      "Host(\`$hooks\`) && (PathPrefix(\`/api/webhooks/\`) || PathPrefix(\`/api/hooks/\`))"
  else
    env_set NOCAP_PUBLIC ""
    env_set NOCAP_PUBLIC_RULE ""
  fi
  # The panel compares this server's address with the DNS of each domain.
  (server_ip) >/dev/null
  # The installer starts everything itself, after its last change.
  [ "${NOCAP_NO_RESTART:-0}" = "1" ] || compose up -d
}

# ---------------------------------------------------------------- VPN
vpn_ready() { [ -f "$WG_CONF" ]; }

vpn_setup() {
  vpn_ready && return 0
  if ! command -v wg >/dev/null 2>&1 || ! command -v qrencode >/dev/null 2>&1; then
    info "Installing WireGuard"
    apt-get update -qq >/dev/null
    DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 \
      apt-get install -y -qq wireguard-tools qrencode >/dev/null \
      || { warn "Could not install wireguard-tools"; return 1; }
  fi
  if ip -4 -o addr show | grep -q " $WG_NET\."; then
    warn "Another network on this server already uses $WG_NET.0/24"
    return 1
  fi
  if ss -lunH "sport = :$WG_PORT" 2>/dev/null | grep -q .; then
    warn "UDP port $WG_PORT is already in use"
    return 1
  fi

  mkdir -p /etc/wireguard
  # Only this interface and the server itself may use the panel's VPN address. Without the rules,
  # apps on this server and neighbours on the same network could reach it too.
  (
    umask 077
    cat > "$WG_CONF" <<EOF
# Made by Nocap Cloud. Add and remove devices with: nocap vpn
[Interface]
Address = $WG_NET.1/24
ListenPort = $WG_PORT
PrivateKey = $(wg genkey)
PostUp = iptables -t raw -I PREROUTING -d $WG_NET.1 ! -i %i -j DROP
PostUp = iptables -t raw -I PREROUTING -d $WG_NET.1 -i lo -j ACCEPT
PostDown = iptables -t raw -D PREROUTING -d $WG_NET.1 ! -i %i -j DROP
PostDown = iptables -t raw -D PREROUTING -d $WG_NET.1 -i lo -j ACCEPT
EOF
  )
  # Docker must be able to start the panel even when the VPN is down, or the way in over SSH
  # would be gone with it.
  echo "net.ipv4.ip_nonlocal_bind = 1" > "$SYSCTL_FILE"
  sysctl -q -p "$SYSCTL_FILE"

  if ! systemctl enable --now "wg-quick@$WG_IF" >/dev/null 2>&1; then
    warn "WireGuard did not start. Some small VPS types do not support it."
    systemctl disable "wg-quick@$WG_IF" >/dev/null 2>&1 || true
    rm -f "$WG_CONF" "$SYSCTL_FILE"
    return 1
  fi
  if command -v ufw >/dev/null 2>&1 && ufw status | grep -q '^Status: active'; then
    ufw allow "$WG_PORT/udp" comment "Nocap Cloud VPN" >/dev/null
    info "Opened UDP port $WG_PORT in ufw"
  fi
}

vpn_reload() {
  # Next to the settings: newer Ubuntu versions do not let wg read files anywhere else.
  tmp="/etc/wireguard/$WG_IF.sync"
  (umask 077; wg-quick strip "$WG_IF" > "$tmp")
  # A restart does the same, but drops the open connections for a moment.
  wg syncconf "$WG_IF" "$tmp" 2>/dev/null || systemctl restart "wg-quick@$WG_IF"
  rm -f "$tmp"
}

check_name() {
  printf '%s' "$1" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9_-]{0,30}$' \
    || fatal "Give the device a name with letters, numbers, - or _ (like: nocap vpn add phone)"
}

# Usage: vpn_add <name> [qr|text]. Shows both when not told which.
vpn_add() {
  check_name "${1:-}"
  vpn_ready || fatal "The VPN is not set up. Run: nocap access vpn"
  ! grep -qx "# device $1" "$WG_CONF" || fatal "There is already a device called $1"

  host=2
  while grep -q "^AllowedIPs = $WG_NET.$host/32" "$WG_CONF"; do host=$((host + 1)); done
  [ "$host" -le 254 ] || fatal "The VPN is full (253 devices)"
  endpoint=$(server_ip)
  case "$endpoint" in *:*) endpoint="[$endpoint]" ;; esac

  private=$(wg genkey)
  shared=$(wg genpsk)
  server_public=$(sed -n 's/^PrivateKey = //p' "$WG_CONF" | wg pubkey)
  cat >> "$WG_CONF" <<EOF
# device $1
[Peer]
PublicKey = $(printf '%s' "$private" | wg pubkey)
PresharedKey = $shared
AllowedIPs = $WG_NET.$host/32
EOF
  vpn_reload

  config="[Interface]
PrivateKey = $private
Address = $WG_NET.$host/32

[Peer]
PublicKey = $server_public
PresharedKey = $shared
Endpoint = $endpoint:$WG_PORT
AllowedIPs = $WG_NET.1/32"

  if [ "${2:-qr}" = "qr" ]; then
    title "VPN for \"$1\": scan with the WireGuard app"
    printf '%s\n' "$config" | qrencode -t ansiutf8
  fi
  if [ "${2:-text}" = "text" ]; then
    title "VPN for \"$1\": copy this into WireGuard on a computer"
    printf '%s\n' "$config"
  fi
  printf '\nThis is for one device, and it is not shown again. Keep it private.\n'
}

vpn_list() {
  vpn_ready || fatal "The VPN is not set up. Run: nocap access vpn"
  awk '/^# device / {name = $3} /^AllowedIPs = / && name {print name, $3; name = ""}' "$WG_CONF" \
    | while read -r name address; do
        seen=$(wg show "$WG_IF" dump | awk -v ip="$address" '$4 == ip {print $5}')
        if [ "${seen:-0}" -gt 0 ]; then when="last seen $(date -d "@$seen" '+%Y-%m-%d %H:%M')"
        else when="never connected"; fi
        printf '%-32s %-16s %s\n' "$name" "${address%/32}" "$when"
      done
}

vpn_remove() {
  check_name "${1:-}"
  vpn_ready || fatal "The VPN is not set up"
  grep -qx "# device $1" "$WG_CONF" || fatal "There is no device called $1. See: nocap vpn list"
  (
    umask 077
    awk -v name="$1" '/^# device / {skip = ($3 == name)} !skip' "$WG_CONF" > "$WG_CONF.tmp"
  )
  mv "$WG_CONF.tmp" "$WG_CONF"
  vpn_reload
  info "Removed $1. It can no longer reach the panel."
}

# Used by install.sh --uninstall --purge.
vpn_purge() {
  vpn_ready || return 0
  systemctl disable --now "wg-quick@$WG_IF" >/dev/null 2>&1 || true
  rm -f "$WG_CONF" "$SYSCTL_FILE"
}

# ---------------------------------------------------------------- commands
set_access() {
  case "${1:-}" in
    vpn)
      vpn_setup || fatal "The VPN could not be set up. Use an SSH tunnel: nocap access ssh"
      env_set NOCAP_VPN_ADDRESS "$WG_NET.1"
      env_set NOCAP_DOMAIN "" ;;
    ssh)
      env_set NOCAP_VPN_ADDRESS ""
      env_set NOCAP_DOMAIN "" ;;
    public)
      [ -n "${2:-}" ] || fatal "Add your domain, or \"auto\". Like: nocap access public panel.example.com"
      domain=$(pick_domain "$2")
      env_set NOCAP_DOMAIN "$domain" ;;
    *) usage; exit 1 ;;
  esac
  env_set NOCAP_ACCESS "$1"
  apply
}

set_webhooks() {
  case "${1:-}" in
    "") usage; exit 1 ;;
    off) env_set NOCAP_HOOKS_DOMAIN "" ;;
    *)
      [ "$(env_get NOCAP_ACCESS)" != "public" ] || fatal "The panel is already public, so webhooks work."
      domain=$(pick_domain "$1")
      env_set NOCAP_HOOKS_DOMAIN "$domain" ;;
  esac
  apply
  if [ "$1" = "off" ]; then info "Webhooks are closed."
  else info "Webhooks work on https://$domain. The rest of the panel stays private."; fi
}

guide() {
  mode=$(env_get NOCAP_ACCESS)
  ip=$(server_ip)
  path="/"
  if curl -fsS "$PANEL/api/setup/status" 2>/dev/null | grep -q '"needsSetup":true'; then
    path="/setup#code=$(env_get NOCAP_SETUP_CODE)"
  fi

  case "$mode" in
    vpn)
      title "Open the panel through the VPN"
      cat <<EOF
  1. Install the WireGuard app on your phone or computer: https://www.wireguard.com/install/
  2. Add this server to it. Each device needs its own code:
       phone      scan the QR code
       computer   Add empty tunnel, then paste the text
     For another device, run: sudo nocap vpn add <name>
  3. Turn the tunnel on and open:
       $BOLD http://$WG_NET.1:3000$path$RESET

  It does not connect? Open UDP port $WG_PORT in your VPS provider's firewall.
  The VPN already encrypts everything, so http:// is safe here.
EOF
      ;;
    public)
      domain=$(env_get NOCAP_DOMAIN)
      title "Open the panel on its public address"
      cat <<EOF
  1. In your DNS, point $domain to $ip (an automatic address needs nothing).
  2. Open ports 80 and 443 in your VPS provider's firewall.
  3. Wait a minute for the certificate and open:
       $BOLD https://$domain$path$RESET
  4. Add a passkey in Security. Anyone can see the sign-in page.
EOF
      ;;
    *)
      title "Open the panel through SSH"
      cat <<EOF
  1. On your computer, run this and leave it open:
       $BOLD ssh -L 3000:localhost:3000 ${SUDO_USER:-root}@$ip$RESET
  2. Open:
       $BOLD http://localhost:3000$path$RESET
EOF
      ;;
  esac
  if [ "$mode" = "vpn" ] || [ "$mode" = "public" ]; then
    title "If that stops working"
    cat <<EOF
  SSH always works. On your computer, run:
    ssh -L 3000:localhost:3000 ${SUDO_USER:-root}@$ip
  Then open http://localhost:3000
  Lost your password, phone or passkey? On the server, run: sudo nocap reset-access
EOF
  fi
  printf '\n  See this again: sudo nocap guide\n\n'
}

wait_for_panel() {
  tries=0
  until curl -fsS "$PANEL/api/health" 2>/dev/null | grep -qF "\"version\":\"$1\""; do
    tries=$((tries + 1))
    [ "$tries" -le 60 ] || return 1
    sleep 2
  done
}

# The panel's database changes with an update, so going back needs both: the old version and the
# data from that moment.
rollback() {
  previous="$INSTALL_DIR/previous"
  [ -f "$previous/database.dump" ] || fatal "There is no earlier version to go back to"
  version=$(sed -n 's/^NOCAP_VERSION=//p' "$previous/.env" | tr -d "'")
  if [ "${1:-}" != "--yes" ]; then
    saved=$(date -r "$previous/database.dump" '+%Y-%m-%d %H:%M')
    printf 'Go back to %s, with its data from %s?\n' "$version" "$saved"
    printf 'What you changed in the panel since then is lost. Your apps and their databases stay as they are. [y/N] '
    read -r answer < /dev/tty
    case "$answer" in y|Y|yes|YES) ;; *) exit 1 ;; esac
  fi

  info "Going back to $version"
  docker rm -f nocap >/dev/null 2>&1 || true
  for file in .env docker-compose.yml install.sh; do cp -p "$previous/$file" "$INSTALL_DIR/$file"; done
  compose up -d --wait postgres >/dev/null 2>&1 || fatal "The database does not start"
  docker exec nocap-postgres dropdb -U nocap --force --if-exists nocap
  docker exec nocap-postgres createdb -U nocap nocap
  docker exec -i nocap-postgres pg_restore -U nocap -d nocap --exit-on-error < "$previous/database.dump"
  compose up -d --remove-orphans
  wait_for_panel "$version" || fatal "The panel did not start. Check: docker logs nocap"
  cp "$previous/nocap.sh" /usr/local/bin/nocap.tmp
  chmod 755 /usr/local/bin/nocap.tmp
  mv /usr/local/bin/nocap.tmp /usr/local/bin/nocap
  rm -rf "$previous"
  info "Nocap Cloud $version is running again."
  exit 0
}

case "${1:-}" in ""|help|-h|--help) usage; exit 0 ;; esac
[ "$(id -u)" -eq 0 ] || fatal "Run with sudo, for example: sudo nocap guide"
[ -f "$ENV_FILE" ] || fatal "Nocap Cloud is not installed in $INSTALL_DIR"

command="$1"
shift
case "$command" in
  guide) guide ;;
  access) set_access "$@"; [ "${NOCAP_NO_RESTART:-0}" = "1" ] || guide ;;
  webhooks) set_webhooks "$@" ;;
  # The installer does the update: it checks signatures, saves the data and goes back on failure.
  # exec, because it also replaces this file.
  update) exec sh "$INSTALL_DIR/install.sh" --update "$@" ;;
  rollback) rollback "$@" ;;
  reset-access) docker exec nocap node dist/index.js reset-access ;;
  vpn)
    action="${1:-}"
    [ $# -eq 0 ] || shift
    case "$action" in
      add) vpn_add "$@" ;;
      list) vpn_list ;;
      remove) vpn_remove "$@" ;;
      purge) vpn_purge ;;
      *) usage; exit 1 ;;
    esac ;;
  *) usage; exit 1 ;;
esac
