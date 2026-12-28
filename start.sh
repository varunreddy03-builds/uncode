#!/bin/sh
# Starts the UNCODE runner (127.0.0.1:4000) in the background and the web app in production mode (127.0.0.1:3000).
set -e
cd "$(dirname "$0")"
ROOT=$(pwd)
RUNNER="$ROOT/runner"
WEB="$ROOT/web"
LOG="${TMPDIR:-/tmp}/uncode-runner.log"

step() { printf '\n==> %s\n' "$1"; }
ok() { printf '  OK  %s\n' "$1"; }
fail() { printf '\nERROR: %s\n' "$1" >&2; exit 1; }
healthy() {
  node -e 'fetch("http://127.0.0.1:4000/health").then(r=>r.json()).then(j=>process.exit(j&&j.ok?0:1)).catch(()=>process.exit(1))' >/dev/null 2>&1
}

step 'Checking dependencies'
command -v node >/dev/null 2>&1 || fail 'Node.js is missing. Run setup.sh first.'
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' || fail 'Node.js 22.18+ is required. Run setup.sh first.'
command -v npm >/dev/null 2>&1 || fail 'npm is missing. Reinstall Node.js 22.18+.'
command -v docker >/dev/null 2>&1 || fail 'Docker is missing. Run setup.sh first.'
docker info >/dev/null 2>&1 || fail 'The Docker engine is not running. Start Docker (or Docker Desktop) and run start.sh again.'
docker image inspect uncode-worker >/dev/null 2>&1 || fail 'The uncode-worker image is missing. Run setup.sh (or: docker build -t uncode-worker runner).'
[ -d "$WEB/node_modules" ] || fail 'Web packages are missing. Run setup.sh first.'
[ -f "$WEB/.next/BUILD_ID" ] || fail 'The web production build is missing. Run setup.sh first (it runs npm run build).'
ok 'Node.js, Docker, uncode-worker image and web build are ready.'

RUNNER_PID=""
cleanup() {
  if [ -n "$RUNNER_PID" ] && kill -0 "$RUNNER_PID" 2>/dev/null; then
    kill "$RUNNER_PID" 2>/dev/null || true
    echo 'Runner stopped.'
  fi
}
trap cleanup EXIT INT TERM

if healthy; then
  ok 'Runner is already running on http://127.0.0.1:4000 (reusing it).'
else
  step 'Starting the runner on http://127.0.0.1:4000'
  (cd "$RUNNER" && exec node server.ts) >"$LOG" 2>&1 &
  RUNNER_PID=$!
  i=0
  while [ "$i" -lt 60 ]; do
    if healthy; then break; fi
    if ! kill -0 "$RUNNER_PID" 2>/dev/null; then break; fi
    i=$((i + 1))
    sleep 0.3
  done
  if ! healthy; then
    echo "--- runner log ---" >&2
    cat "$LOG" >&2 || true
    fail 'The runner did not become healthy on http://127.0.0.1:4000.'
  fi
  ok 'Runner is healthy (http://127.0.0.1:4000).'
fi

if node -e 'const s=require("net").connect(3000,"127.0.0.1");s.on("connect",()=>{s.destroy();process.exit(0)});s.on("error",()=>process.exit(1))' 2>/dev/null; then
  fail 'Port 3000 is already in use. If UNCODE is already open, visit http://127.0.0.1:3000; otherwise stop the other program and run start.sh again.'
fi

printf '\nUNCODE is starting. Open http://127.0.0.1:3000 in your browser. Press Ctrl+C to stop.\n'
cd "$WEB"
npm run start
