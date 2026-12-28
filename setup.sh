#!/bin/sh
# UNCODE setup (Linux / macOS / Git Bash): checks dependencies, builds the Docker worker image,
# verifies every toolchain inside it, installs web packages, runs the real tests and builds the web app.
set -e
cd "$(dirname "$0")"
ROOT=$(pwd)
RUNNER="$ROOT/runner"
WEB="$ROOT/web"

step() { printf '\n==> %s\n' "$1"; }
ok() { printf '  OK  %s\n' "$1"; }
warn() { printf '  WARN %s\n' "$1" >&2; }
fail() { printf '\nERROR: %s\n' "$1" >&2; exit 1; }

echo "UNCODE setup"

# --- Node.js -----------------------------------------------------------------
step 'Checking Node.js (22.18 or newer is required)'
command -v node >/dev/null 2>&1 || fail 'Node.js was not found. Install Node.js 22.18+ from https://nodejs.org (or your package manager) and run setup.sh again.'
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' \
  || fail "Node.js $(node --version) is too old. Install Node.js 22.18+ from https://nodejs.org and run setup.sh again."
command -v npm >/dev/null 2>&1 || fail 'npm was not found next to Node.js. Reinstall Node.js 22.18+.'
ok "Node.js $(node --version), npm $(npm --version)"

# --- Docker ------------------------------------------------------------------
step 'Checking Docker'
command -v docker >/dev/null 2>&1 || fail 'Docker was not found. Install Docker Engine (Linux) or Docker Desktop (macOS/Windows) from https://docs.docker.com/get-docker/ and run setup.sh again.'
if ! docker info >/dev/null 2>&1; then
  fail 'The Docker engine is not running or this user cannot access it. Start Docker (or Docker Desktop), make sure `docker info` succeeds (on Linux add your user to the docker group or use sudo), then run setup.sh again.'
fi
ok "Docker engine $(docker version --format '{{.Server.Version}}') is running."

# --- Worker image ------------------------------------------------------------
step 'Building the uncode-worker Docker image (GCC, G++, GDB, Python 3, OpenJDK, Node.js)'
docker build -t uncode-worker "$RUNNER" || fail 'docker build failed. Read the build output above and fix runner/Dockerfile.'
ok 'Image uncode-worker built.'

step 'Verifying installed tool versions inside the worker image'
docker run --rm uncode-worker sh -c 'gcc --version | head -n1; g++ --version | head -n1; gdb --version | head -n1; python3 --version; javac -version 2>&1; java -version 2>&1 | head -n1; node --version' \
  || fail 'A required tool is missing inside uncode-worker. Check runner/Dockerfile and rebuild.'
ok 'All seven required tools responded inside the container.'

# --- Project dependencies ----------------------------------------------------
step 'Installing project dependencies'
echo '  Runner: no npm dependencies (uses Node.js built-ins only).'
(cd "$WEB" && npm install --no-audit --no-fund) || fail 'npm install failed in the web folder.'
ok 'Web dependencies installed.'

step 'Building the web app (production build)'
(cd "$WEB" && npm run build) || fail 'npm run build failed in the web folder.'
ok 'Production build created in web/.next.'

# --- Real test suite ---------------------------------------------------------
step 'Running the UNCODE test suite against the real Docker worker (this takes several minutes)'
echo '  Covers execution for C, C++, Python, Java and JavaScript, the sandbox security controls and the GDB / Python / JDI debuggers.'
(cd "$RUNNER" && node --test --test-concurrency=1) || fail 'Some tests failed. Read the failing test output above, fix the problem, then run setup.sh again.'
ok 'All tests passed.'

printf '\nSetup verified.\n'
echo 'Next steps:'
echo '  1. Start UNCODE:  sh start.sh   (Windows: powershell -ExecutionPolicy Bypass -File start.ps1)'
echo '  2. Open http://127.0.0.1:3000 in your browser.'
echo '  3. Check the Compilers page to see the live toolchain verification from inside the worker container.'
