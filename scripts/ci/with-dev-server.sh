#!/usr/bin/env bash
# Start the app in dev mode, wait until it is healthy, then run the given command against it, as ci.yml does.
# Used by the .e2e jobs in .gitlab-ci.yml.
set -euo pipefail
[ $# -gt 0 ] || { echo "no command to run"; exit 2; }
npm run dev &
trap 'kill %1 2>/dev/null || true' EXIT
for _ in $(seq 1 90); do
  if curl -sf http://localhost:3000/api/health > /dev/null; then "$@"; exit; fi
  sleep 2
done
echo "server did not become ready on :3000 within about 180 s"; exit 1
