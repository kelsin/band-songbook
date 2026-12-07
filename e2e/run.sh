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
renderer=songbook-e2e-renderer
network=songbook-e2e-render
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
  docker rm -f "$name" "$renderer" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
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
docker rm -f "$name" "$renderer" >/dev/null 2>&1 || true
docker network rm "$network" >/dev/null 2>&1 || true
docker volume rm "$volume" >/dev/null 2>&1 || true
# The renderer: no data, no secrets, on an internal network (no egress); same hardening as compose.
docker network create --internal "$network" >/dev/null
docker run -d --name "$renderer" --network "$network" --network-alias renderer \
  --user node --read-only --tmpfs /tmp:size=256m,mode=1777,noexec,nosuid,nodev \
  --tmpfs /data:size=1m,mode=1777,noexec,nosuid,nodev \
  --cap-drop ALL --security-opt no-new-privileges:true --memory 2g --cpus 2 --pids-limit 256 \
  --health-cmd "node -e \"fetch('http://127.0.0.1:8081/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))\"" \
  --health-interval 2s --health-start-period 30s \
  "$image" node dist/renderer.mjs >/dev/null
# Same settings as docker-compose.example.yml, plus access to the stub and trust in its CA.
docker run -d --name "$name" \
  -p "$SONGBOOK_PORT:3000" \
  -e SONGBOOK_BASE_URL -e SONGBOOK_SESSION_SECRET -e SONGBOOK_SETUP_TOKEN \
  -e SONGBOOK_OIDC_ISSUER -e SONGBOOK_OIDC_CLIENT_ID -e SONGBOOK_OIDC_CLIENT_SECRET \
  -e SONGBOOK_RENDERER_URL=http://renderer:8081 \
  -e NODE_EXTRA_CA_CERTS=/e2e/ca.pem -v "$work/ca.pem:/e2e/ca.pem:ro" \
  --add-host host.docker.internal:host-gateway \
  -v "$volume:/data" \
  --user node --read-only --tmpfs /tmp:size=256m,mode=1777,noexec,nosuid,nodev \
  --cap-drop ALL --security-opt no-new-privileges:true --memory 2g --pids-limit 256 \
  "$image" >/dev/null
# Join the internal network after start so the app keeps its published port and the default network.
docker network connect "$network" "$name"

wait_healthy() {
  for _ in $(seq 60); do
    health="$(docker inspect -f '{{.State.Health.Status}}' "$1")"
    [ "$health" = healthy ] && return 0
    [ "$(docker inspect -f '{{.State.Running}}' "$1")" = true ] || { echo "$1 exited"; return 1; }
    sleep 2
  done
  echo "$1 not healthy: $health"
  return 1
}
wait_healthy "$renderer"

for _ in $(seq 60); do
  health="$(docker inspect -f '{{.State.Health.Status}}' "$name")"
  [ "$health" = healthy ] && break
  [ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ] || { echo "container exited"; exit 1; }
  sleep 2
done
[ "$health" = healthy ] || { echo "container not healthy: $health"; exit 1; }

# The production hardening really is in effect inside the running container.
docker exec "$name" sh -ec '
  test "$(id -u)" != 0
  ! touch /app/.rw-check 2>/dev/null
  grep -q "^CapEff:[[:space:]]*0*$" /proc/self/status
  grep " /tmp " /proc/mounts | grep -q noexec
  echo "app container checks: uid $(id -u), read-only rootfs, noexec /tmp, no capabilities"
'
docker exec "$renderer" sh -ec '
  test "$LILYPOND_REQUIRE_LIMITS" = 1
  test -x /usr/bin/prlimit
  test "$(id -u)" != 0
  ! touch /app/.rw-check 2>/dev/null
  grep -q "^CapEff:[[:space:]]*0*$" /proc/self/status
  grep " /tmp " /proc/mounts | grep -q noexec
  test -z "$SONGBOOK_SESSION_SECRET"
  # /data (the image VOLUME) is a tmpfs here: writable, but nothing on it can run.
  printf "#!/bin/sh\necho x\n" >/data/x.sh && chmod +x /data/x.sh
  ! /data/x.sh 2>/dev/null
  grep " /data " /proc/mounts | grep -q "tmpfs.*noexec"
  # no DNS for the outside world, and no route to it
  ! node -e "require(\"dns\").promises.lookup(\"example.com\").then(() => process.exit(0), () => process.exit(1))"
  ! node -e "fetch(\"http://1.1.1.1\", {signal: AbortSignal.timeout(3000)}).then(() => process.exit(0), () => process.exit(1))"
  lilypond --version | head -1
  echo "renderer checks: limits required, prlimit present, uid $(id -u), read-only rootfs, noexec /tmp, no capabilities, no secrets, no egress"
'

# A render cannot leave processes behind: start one that escapes its session, let the app
# trigger a render, and check it is gone while the renderer itself is still serving.
docker exec "$renderer" sh -c "setsid sleep 1000 >/dev/null 2>&1 &"
sleeper() { docker exec "$renderer" sh -c "grep -l '^sleep\$' /proc/[0-9]*/comm 2>/dev/null | wc -l" | tr -d ' '; }
[ "$(sleeper)" = 1 ] || { echo "escaped process did not start"; exit 1; }
docker exec "$name" node -e "
  const t = { name: 'Standard', strings: ['E2','A2','D3','G3','B3','E4'] };
  fetch('http://renderer:8081/chord', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chord: 'Am', tuning: t }) })
    .then((r) => r.json()).then((j) => process.exit(j.ok ? 0 : 1), () => process.exit(1));"
[ "$(sleeper)" = 0 ] || { echo "escaped process survived a render"; exit 1; }
wait_healthy "$renderer"
echo "renderer checks: escaped processes are killed after a render and the renderer survives"

pnpm exec playwright install chromium
E2E_STUB_URL="https://localhost:$stub_port" pnpm exec playwright test -c e2e/playwright.config.ts "$@"
