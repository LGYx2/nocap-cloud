#!/bin/sh
# Nocap Cloud installer.
#
#   curl -fsSL https://get.nocapcloud.click | sudo sh
#   curl -fsSL https://get.nocapcloud.click | sudo sh -s -- --version v0.1.0
#
# Options:
#   --version <tag>   Install a specific release instead of the latest
#   --update          Move an installed server to the latest release (same as: nocap update)
#   --access <how>    Who can reach the panel: vpn (default), ssh or public
#   --domain <name>   Public panel on this domain, or "auto" for an automatic address
#   --uninstall       Stop and remove the stack, keep the data
#   --purge           With --uninstall, also delete the data and /opt/nocapcloud
#   --yes             Do not ask for confirmation
#
# Running it again on an installed server repairs the setup and keeps your data and secrets.
#
# Everything it downloads is checked: releases are signed by the release workflow of this
# repository, and nothing is changed on the server when a signature does not match.

set -eu

REPO="LGYx2/nocap-cloud"
INSTALL_DIR="${NOCAP_DIR:-/opt/nocapcloud}"
HEALTH_URL="http://127.0.0.1:3000/api/health"
CLI="/usr/local/bin/nocap"
# For testing the installer itself: take its files from this folder, and images already built here.
LOCAL_FILES="${NOCAP_LOCAL_FILES:-}"
START_TRIES="${NOCAP_START_TRIES:-60}"

IMAGE="ghcr.io/lgyx2/nocap"
# Where the files come from does not matter for trust: their signature is checked.
RELEASES="${NOCAP_RELEASES_URL:-https://github.com/$REPO/releases/download}"
# The tool that checks the signatures, pinned to one exact build.
COSIGN="ghcr.io/sigstore/cosign/cosign:v3.1.6@sha256:7d08ec40d6f6fd9ced81a498c367ee6d4dd90d73218f58a791f78661bdbef769"

VERSION=""
UPDATE=0
ACCESS=""
DOMAIN=""
UNINSTALL=0
PURGE=0
ASSUME_YES=0

if [ -t 1 ]; then
  BOLD="$(printf '\033[1m')"; BLUE="$(printf '\033[38;5;63m')"; RED="$(printf '\033[31m')"
  YELLOW="$(printf '\033[33m')"; RESET="$(printf '\033[0m')"
else
  BOLD=""; BLUE=""; RED=""; YELLOW=""; RESET=""
fi

info() { printf '%s==>%s %s\n' "$BLUE" "$RESET" "$1"; }
warn() { printf '%swarning:%s %s\n' "$YELLOW" "$RESET" "$1" >&2; }
fatal() { printf '%serror:%s %s\n' "$RED" "$RESET" "$1" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --version) [ $# -ge 2 ] || fatal "--version needs a value, for example v0.1.0"; VERSION="$2"; shift 2 ;;
    --update) UPDATE=1; shift ;;
    --access)
      case "${2:-}" in
        vpn|ssh|public) ACCESS="$2"; shift 2 ;;
        *) fatal "--access needs vpn, ssh or public" ;;
      esac ;;
    --domain) [ $# -ge 2 ] || fatal "--domain needs a value, for example panel.example.com"; DOMAIN="$2"; shift 2 ;;
    --uninstall) UNINSTALL=1; shift ;;
    --purge) PURGE=1; shift ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    -h|--help)
      cat <<'EOF'
Nocap Cloud installer

  --version <tag>   Install a specific release instead of the latest
  --update          Move an installed server to the latest release
  --access <how>    Who can reach the panel:
                      vpn      only your devices, through WireGuard (default)
                      ssh      only through an SSH tunnel
                      public   anyone can open the sign-in page (needs --domain)
  --domain <name>   Public panel on this domain, or "auto" for an automatic address
  --uninstall       Stop and remove the stack, keep the data
  --purge           With --uninstall, also delete the data and /opt/nocapcloud
  --yes             Do not ask for confirmation
EOF
      exit 0 ;;
    *) fatal "Unknown option: $1" ;;
  esac
done

[ -z "$DOMAIN" ] || [ -n "$ACCESS" ] || ACCESS="public"
[ "$ACCESS" = "public" ] && [ -z "$DOMAIN" ] && fatal "--access public needs --domain panel.example.com (or --domain auto)"
[ -n "$DOMAIN" ] && [ "$ACCESS" != "public" ] && fatal "--domain is for --access public"

confirm() {
  [ "$ASSUME_YES" -eq 1 ] && return 0
  [ -r /dev/tty ] || fatal "Run with --yes to confirm without a terminal"
  printf '%s [y/N] ' "$1"
  read -r answer < /dev/tty
  case "$answer" in y|Y|yes|YES) return 0 ;; *) return 1 ;; esac
}

[ "$(id -u)" -eq 0 ] || fatal "Run as root, for example: curl -fsSL https://get.nocapcloud.click | sudo sh"

compose() { docker compose --project-directory "$INSTALL_DIR" "$@"; }

# ---------------------------------------------------------------- uninstall
if [ "$UNINSTALL" -eq 1 ]; then
  [ -f "$INSTALL_DIR/docker-compose.yml" ] || fatal "Nocap Cloud is not installed in $INSTALL_DIR"
  if [ "$PURGE" -eq 1 ]; then
    confirm "This deletes the database, certificates and $INSTALL_DIR. Continue?" || exit 1
    [ ! -x "$CLI" ] || "$CLI" vpn purge
    compose down --volumes
    rm -rf "$INSTALL_DIR"
    rm -f "$CLI"
    info "Nocap Cloud and its data are removed."
  else
    compose down
    info "Nocap Cloud is stopped and removed. Data volumes are kept."
  fi
  exit 0
fi

# ---------------------------------------------------------------- checks
info "Checking the server"

[ -r /etc/os-release ] || fatal "Cannot read /etc/os-release"
# In a subshell, because that file also sets VERSION.
# shellcheck disable=SC1091
os=$(. /etc/os-release && printf '%s %s' "${ID:-}" "${VERSION_ID:-}")
# shellcheck disable=SC1091
os_name=$(. /etc/os-release && printf '%s' "${PRETTY_NAME:-unknown}")
if [ "$os" != "ubuntu 22.04" ] && [ "$os" != "ubuntu 24.04" ]; then
  if [ "${NOCAP_SKIP_OS_CHECK:-0}" = "1" ]; then
    warn "Unsupported system ($os_name), continuing because NOCAP_SKIP_OS_CHECK=1"
  else
    fatal "Nocap Cloud supports Ubuntu 22.04 and 24.04. Found $os_name."
  fi
fi

case "$(uname -m)" in
  x86_64|amd64) ;;
  aarch64|arm64) ;;
  *) fatal "Unsupported CPU architecture: $(uname -m). Use amd64 or arm64." ;;
esac

mem_kb=$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)
if [ "$mem_kb" -lt 900000 ]; then
  fatal "At least 1 GB of RAM is needed. Found $((mem_kb / 1024)) MB."
elif [ "$mem_kb" -lt 1900000 ]; then
  warn "Found $((mem_kb / 1024)) MB of RAM. 2 GB is recommended, because builds need memory."
fi

disk_kb=$(df -Pk / | awk 'NR == 2 {print $4}')
if [ "$disk_kb" -lt 10000000 ]; then
  fatal "At least 10 GB of free disk is needed (20 GB recommended). Found $((disk_kb / 1048576)) GB."
elif [ "$disk_kb" -lt 20000000 ]; then
  warn "Found $((disk_kb / 1048576)) GB of free disk. 20 GB is recommended."
fi

existing=0
[ -f "$INSTALL_DIR/.env" ] && existing=1

if [ "$existing" -eq 0 ] && command -v ss >/dev/null 2>&1; then
  for port in 80 443 3000; do
    if ss -ltnH "sport = :$port" | grep -q .; then
      fatal "Port $port is already in use. Stop the program using it and run the installer again."
    fi
  done
fi

command -v curl >/dev/null 2>&1 || fatal "curl is required"

# ---------------------------------------------------------------- docker
if ! command -v docker >/dev/null 2>&1; then
  info "Installing Docker"
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null 2>&1 || fatal "The Docker Compose plugin is missing. Install docker-compose-plugin."
systemctl enable --now docker >/dev/null 2>&1 || true

# ---------------------------------------------------------------- version
latest_version() {
  curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" \
    | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n 1
}
# A test version such as v1.0.0-rc.1 comes before v1.0.0: "~" sorts before the end of a line.
newest_of() { printf '%s\n%s\n' "$1" "$2" | tr - '~' | sort -V | tail -n 1 | tr '~' -; }
current=""
[ "$existing" -eq 0 ] || current=$(sed -n 's/^NOCAP_VERSION=//p' "$INSTALL_DIR/.env" | tr -d "'")
[ "$UPDATE" -eq 0 ] || [ "$existing" -eq 1 ] || fatal "Nocap Cloud is not installed in $INSTALL_DIR"

if [ -z "$VERSION" ]; then
  if [ "$existing" -eq 1 ] && [ "$UPDATE" -eq 0 ]; then VERSION="$current"; else VERSION=$(latest_version); fi
  if [ "$UPDATE" -eq 1 ] && [ -n "$VERSION" ]; then
    newest=$(newest_of "$current" "$VERSION")
    if [ "$newest" = "$current" ]; then
      info "Nocap Cloud $current is the latest version."
      exit 0
    fi
  fi
fi
[ -n "$VERSION" ] || fatal "Could not find the latest release. Try again with --version."
if [ -n "$current" ] && [ "$current" != "$VERSION" ]; then
  info "Updating Nocap Cloud from $current to $VERSION"
else
  info "Installing Nocap Cloud $VERSION"
fi

# ---------------------------------------------------------------- download and check
mkdir -p "$INSTALL_DIR"
chmod 700 "$INSTALL_DIR"
STAGE="$INSTALL_DIR/next"
rm -rf "$STAGE"
mkdir -m 755 "$STAGE"

fetch() {
  url="$RELEASES/$VERSION/$1"
  curl -fsSL "$url" -o "$STAGE/$1" || fatal "Could not download $url"
  chmod 644 "$STAGE/$1"
}

# Passes only for something signed by this repository's release workflow, for exactly this version.
signed() {
  what="$1"; shift
  docker run --rm --tmpfs /tmp:mode=1777 -e HOME=/tmp -v "$STAGE:/files:ro" "$COSIGN" "$what" \
    --certificate-identity "https://github.com/$REPO/.github/workflows/release.yml@refs/tags/$VERSION" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com "$@" > "$STAGE/check.log" 2>&1 \
    || { tail -n 5 "$STAGE/check.log" >&2; return 1; }
}

image_ref=""
if [ -n "$LOCAL_FILES" ]; then
  warn "Testing with local files: signatures are not checked"
  for file in docker-compose.yml nocap.sh install.sh; do cp "$LOCAL_FILES/$file" "$STAGE/$file"; done
else
  info "Downloading and checking the signatures"
  for file in docker-compose.yml nocap.sh install.sh SHA256SUMS SHA256SUMS.sigstore.json; do
    fetch "$file"
  done
  signed verify-blob --bundle /files/SHA256SUMS.sigstore.json /files/SHA256SUMS \
    || fatal "The signature of $VERSION is not valid. Nothing was changed."
  (cd "$STAGE" && sha256sum --check --quiet --strict SHA256SUMS) \
    || fatal "The files of $VERSION are not the signed ones. Nothing was changed."
  for file in docker-compose.yml nocap.sh install.sh; do
    grep -q " [ *]$file$" "$STAGE/SHA256SUMS" || fatal "$file is not in the signed list. Nothing was changed."
  done
  docker pull --quiet "$IMAGE:$VERSION" >/dev/null || fatal "Could not download $IMAGE:$VERSION"
  # From here on the exact build is named, so nobody can swap what is behind the version's tag.
  digest=$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$IMAGE:$VERSION" \
    | sed -n "s|^$IMAGE@||p" | head -n 1)
  [ -n "$digest" ] || fatal "Could not read the image's digest. Nothing was changed."
  image_ref="$IMAGE:$VERSION@$digest"
  signed verify "$IMAGE@$digest" || fatal "The image of $VERSION is not signed by Nocap Cloud. Nothing was changed."
fi

# ---------------------------------------------------------------- backup before an update
updating=0
if [ -n "$current" ] && [ "$current" != "$VERSION" ]; then
  updating=1
  info "Saving the database and settings of $current"
  mkdir -p "$INSTALL_DIR/backups"
  chmod 700 "$INSTALL_DIR/backups"
  compose up -d --wait postgres >/dev/null 2>&1 || fatal "The database does not start, so there is nothing to go back to. Not updating."
  dump="$INSTALL_DIR/backups/$(date -u +%Y%m%d-%H%M%S)-$current.dump"
  (umask 077; docker exec nocap-postgres pg_dump -U nocap -Fc nocap > "$dump") \
    || { rm -f "$dump"; fatal "Could not save the database. Not updating."; }
  rm -rf "$INSTALL_DIR/previous"
  mkdir -m 700 "$INSTALL_DIR/previous"
  cp -p "$INSTALL_DIR/.env" "$INSTALL_DIR/docker-compose.yml" "$INSTALL_DIR/previous/"
  cp -p "$CLI" "$INSTALL_DIR/previous/nocap.sh"
  cp -p "$INSTALL_DIR/install.sh" "$INSTALL_DIR/previous/install.sh"
  ln "$dump" "$INSTALL_DIR/previous/database.dump"
  # Keep the last five.
  find "$INSTALL_DIR/backups" -name '*.dump' | sort -r | tail -n +6 | while read -r old; do rm -f "$old"; done
fi

# ---------------------------------------------------------------- files
mv "$STAGE/docker-compose.yml" "$INSTALL_DIR/docker-compose.yml"
mv "$STAGE/install.sh" "$INSTALL_DIR/install.sh"
# To a name next to it first: replacing the running command in one move is safe.
cp "$STAGE/nocap.sh" "$CLI.tmp"
chmod 755 "$CLI.tmp"
mv "$CLI.tmp" "$CLI"
rm -rf "$STAGE"

random_hex() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$1"
  else
    od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'
  fi
}

if [ "$existing" -eq 0 ]; then
  info "Generating secrets"
  umask 077
  cat > "$INSTALL_DIR/.env" <<EOF
# Nocap Cloud settings. Keep this file private: it holds the database password and the master key.
NOCAP_VERSION=$VERSION
POSTGRES_PASSWORD=$(random_hex 24)
NOCAP_SECRET=$(random_hex 32)
NOCAP_SETUP_CODE=$(random_hex 10)
EOF
else
  # Keep the existing secrets; only update the version.
  sed -i "s/^NOCAP_VERSION=.*/NOCAP_VERSION=$VERSION/" "$INSTALL_DIR/.env"
fi

# The exact, checked build. Empty when testing with local images.
sed -i '/^NOCAP_IMAGE=/d' "$INSTALL_DIR/.env"
[ -z "$image_ref" ] || echo "NOCAP_IMAGE=$image_ref" >> "$INSTALL_DIR/.env"

# The Docker guard runs as an unprivileged user; this group lets it use the Docker socket.
DOCKER_GID=$(stat -c %g /var/run/docker.sock 2>/dev/null || echo 0)
if grep -q '^DOCKER_GID=' "$INSTALL_DIR/.env"; then
  sed -i "s/^DOCKER_GID=.*/DOCKER_GID=$DOCKER_GID/" "$INSTALL_DIR/.env"
else
  echo "DOCKER_GID=$DOCKER_GID" >> "$INSTALL_DIR/.env"
fi
chmod 600 "$INSTALL_DIR/.env"

# ---------------------------------------------------------------- who can reach the panel
# Also when an earlier try stopped before this point.
if [ -z "$ACCESS" ] && ! grep -q '^NOCAP_ACCESS=' "$INSTALL_DIR/.env"; then
  if NOCAP_NO_RESTART=1 "$CLI" access vpn; then :; else
    warn "Continuing without the VPN. The panel opens through an SSH tunnel."
    ACCESS="ssh"
  fi
fi
[ -z "$ACCESS" ] || NOCAP_NO_RESTART=1 "$CLI" access "$ACCESS" "$DOMAIN"

# ---------------------------------------------------------------- start
started=1
info "Downloading images"
policy="always"
[ -z "$LOCAL_FILES" ] || policy="missing"
compose pull --quiet --policy "$policy" || started=0
info "Starting Nocap Cloud"
[ "$started" -eq 0 ] || compose up -d --remove-orphans || started=0

info "Waiting for the panel to start"
tries=0
while [ "$started" -eq 1 ]; do
  # The version too, so an old container that still answers does not count.
  curl -fsS "$HEALTH_URL" 2>/dev/null | grep -qF "\"version\":\"$VERSION\"" && break
  tries=$((tries + 1))
  [ "$tries" -le "$START_TRIES" ] || started=0
  sleep 2
done
if [ "$started" -eq 0 ]; then
  docker logs --tail 20 nocap 2>&1 | sed 's/^/  /' >&2 || true
  if [ "$updating" -eq 1 ]; then
    warn "$VERSION did not start. Going back to $current"
    sh "$INSTALL_DIR/previous/nocap.sh" rollback --yes
    fatal "The update failed, and $current is running again with its data. Your apps were not touched."
  fi
  fatal "The panel did not start. Check the logs with: docker logs nocap"
fi

if [ "$updating" -eq 1 ]; then
  info "Nocap Cloud $VERSION is running. To go back: sudo nocap rollback"
  exit 0
fi

printf '\n%sNocap Cloud %s is running.%s\n\n' "$BOLD" "$VERSION" "$RESET"
if grep -q "^NOCAP_ACCESS='vpn'" "$INSTALL_DIR/.env" && ! "$CLI" vpn list | grep -q .; then
  "$CLI" vpn add phone qr
  "$CLI" vpn add computer text
fi
"$CLI" guide
