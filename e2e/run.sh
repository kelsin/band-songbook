#!/usr/bin/env bash
# Builds the songbook image, starts it with the same hardening as docker-compose.example.yml
# (plain `docker run`, so Compose is not required) and an OIDC stub on the host, runs the
# Playwright smoke test, and tears everything down.
# Usage: pnpm e2e   (or e2e/run.sh [extra playwright args])
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

work="$root/e2e/.work"
image=songbook
name=songbook-e2e
volume=songbook-e2e-data
stub_port=9443
stub_pid=""

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "--- container logs ---"
    docker logs "$name" 2>&1 | tail -50 || true
    echo "--- oidc stub log ---"
    tail -20 "$work/stub.log" 2>/dev/null || true
  fi
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
  [ -n "$stub_pid" ] && kill "$stub_pid" 2>/dev/null || true
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT

rm -rf "$work" && mkdir -p "$work"

for port in 3000 "$stub_port"; do
  if curl -s -o /dev/null --max-time 2 "http://localhost:$port/"; then
    echo "port $port is already in use; stop whatever is listening there first" >&2
    exit 1
  fi
done

# Throwaway CA and certificate for the stub (the server only trusts https issuers).
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=songbook e2e CA" \
  -keyout "$work/ca.key" -out "$work/ca.pem" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=localhost" \
  -keyout "$work/stub.key" -out "$work/stub.csr" 2>/dev/null
printf 'subjectAltName=DNS:localhost,DNS:host.docker.internal\n' >"$work/ext.cnf"
openssl x509 -req -in "$work/stub.csr" -CA "$work/ca.pem" -CAkey "$work/ca.key" -CAcreateserial \
  -days 1 -extfile "$work/ext.cnf" -out "$work/stub.pem" 2>/dev/null

export SONGBOOK_PORT=3000
export SONGBOOK_BASE_URL="http://localhost:$SONGBOOK_PORT"
export SONGBOOK_SETUP_TOKEN="$(openssl rand -hex 24)"
export SONGBOOK_SESSION_SECRET="$(openssl rand -hex 24)"
export SONGBOOK_OIDC_ISSUER="https://host.docker.internal:$stub_port"
export SONGBOOK_OIDC_CLIENT_ID=songbook-e2e
export SONGBOOK_OIDC_CLIENT_SECRET="$(openssl rand -hex 16)"

STUB_PORT=$stub_port STUB_ISSUER="$SONGBOOK_OIDC_ISSUER" STUB_BROWSER_BASE="https://localhost:$stub_port" \
  STUB_CLIENT_ID="$SONGBOOK_OIDC_CLIENT_ID" STUB_CLIENT_SECRET="$SONGBOOK_OIDC_CLIENT_SECRET" \
  STUB_TLS_KEY="$work/stub.key" STUB_TLS_CERT="$work/stub.pem" \
  node e2e/oidc-stub.mjs >"$work/stub.log" 2>&1 &
stub_pid=$!

docker build -t "$image" .
docker rm -f "$name" >/dev/null 2>&1 || true
docker volume rm "$volume" >/dev/null 2>&1 || true
# Same settings as docker-compose.example.yml, plus access to the stub and trust in its CA.
docker run -d --name "$name" \
  -p "$SONGBOOK_PORT:3000" \
  -e SONGBOOK_BASE_URL -e SONGBOOK_SESSION_SECRET -e SONGBOOK_SETUP_TOKEN \
  -e SONGBOOK_OIDC_ISSUER -e SONGBOOK_OIDC_CLIENT_ID -e SONGBOOK_OIDC_CLIENT_SECRET \
  -e LILYPOND_CONCURRENCY=2 \
  -e NODE_EXTRA_CA_CERTS=/e2e/ca.pem -v "$work/ca.pem:/e2e/ca.pem:ro" \
  --add-host host.docker.internal:host-gateway \
  -v "$volume:/data" \
  --user node --read-only --tmpfs /tmp:size=256m,mode=1777,noexec,nosuid,nodev \
  --cap-drop ALL --security-opt no-new-privileges:true --memory 2g --pids-limit 256 \
  "$image" >/dev/null

for _ in $(seq 60); do
  health="$(docker inspect -f '{{.State.Health.Status}}' "$name")"
  [ "$health" = healthy ] && break
  [ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ] || { echo "container exited"; exit 1; }
  sleep 2
done
[ "$health" = healthy ] || { echo "container not healthy: $health"; exit 1; }

# The production hardening really is in effect inside the running container.
docker exec "$name" sh -ec '
  test "$LILYPOND_REQUIRE_LIMITS" = 1
  test -x /usr/bin/prlimit
  test "$(id -u)" != 0
  ! touch /app/.rw-check 2>/dev/null
  grep -q "^CapEff:[[:space:]]*0*$" /proc/self/status
  grep " /tmp " /proc/mounts | grep -q noexec
  lilypond --version | head -1
  echo "container checks: LILYPOND_REQUIRE_LIMITS=1, prlimit present, uid $(id -u), read-only rootfs, noexec /tmp, no capabilities"
'

pnpm exec playwright install chromium
E2E_STUB_URL="https://localhost:$stub_port" pnpm exec playwright test -c e2e/playwright.config.ts "$@"
