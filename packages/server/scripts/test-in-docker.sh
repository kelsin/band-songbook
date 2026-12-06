#!/usr/bin/env bash
# Runs the LilyPond renderer tests in a throwaway Linux container that has LilyPond
# installed (it is not needed on the host). Copies the repo (minus node_modules) into
# the container, installs deps, and runs packages/server/test/lilypond.test.ts.
# --init gives the container a PID 1 that reaps killed processes (the timeout test checks this).
# Usage: packages/server/scripts/test-in-docker.sh [extra vitest args]
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
image=songbook-lilypond-test

docker build -q -t "$image" - <<'DOCKERFILE' >/dev/null
FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends lilypond python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
RUN corepack enable
DOCKERFILE

docker run --rm --init -v "$root":/src:ro "$image" bash -c '
  set -e
  lilypond --version | head -1
  mkdir /work && cd /src && tar c --exclude=node_modules --exclude=.git . | tar x -C /work
  cd /work && CI=1 pnpm install --frozen-lockfile >/dev/null
  pnpm vitest run packages/server/test/lilypond.test.ts '"$*"'
'
