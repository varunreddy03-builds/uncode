#Requires -Version 5.1
# UNCODE setup: checks dependencies (asking before installing anything), builds the Docker worker
# image, verifies every toolchain inside it, runs the real test suite and builds the web app.
$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
$Runner = Join-Path $Root 'runner'
$Web = Join-Path $Root 'web'

function Step([string]$msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Ok([string]$msg) { Write-Host "  OK  $msg" -ForegroundColor Green }
function Warn([string]$msg) { Write-Host "  WARN $msg" -ForegroundColor Yellow }
function Fail([string]$msg) { Write-Host "`nERROR: $msg" -ForegroundColor Red; exit 1 }
function Confirm-Step([string]$question) {
  try { $answer = Read-Host "$question [y/N]" } catch { return $false }
  return $answer -match '^(y|yes)$'
}
function Test-Docker {
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & cmd.exe /c 'docker info >nul 2>&1'; return ($LASTEXITCODE -eq 0) } finally { $ErrorActionPreference = $old }
}

Write-Host "UNCODE setup"
Write-Host "Host: Windows $([Environment]::OSVersion.Version), PowerShell $($PSVersionTable.PSVersion)"

# --- Node.js ---------------------------------------------------------------
Step 'Checking Node.js (22.18 or newer is required)'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Warn 'Node.js was not found on PATH.'
  if ((Get-Command winget -ErrorAction SilentlyContinue) -and (Confirm-Step 'Install Node.js LTS with winget now?')) {
    & winget install -e --id OpenJS.NodeJS.LTS
    if ($LASTEXITCODE -ne 0) { Fail 'winget could not install Node.js. Install it manually from https://nodejs.org and run setup.ps1 again.' }
    Fail 'Node.js was installed. Open a NEW terminal and run setup.ps1 again so PATH is updated.'
  }
  Fail 'Node.js 22.18+ is required. Install it from https://nodejs.org or with: winget install -e --id OpenJS.NodeJS.LTS, then reopen the terminal and run setup.ps1 again.'
}
$nodeVersion = (& node -e 'process.stdout.write(process.versions.node)')
& node -e 'const m=/^(\d+)\.(\d+)/.exec(process.versions.node);process.exit(+m[1]>22||(+m[1]===22&&+m[2]>=18)?0:1)'
if ($LASTEXITCODE -ne 0) {
  Warn "Node.js $nodeVersion is too old (22.18+ needed)."
  if ((Get-Command winget -ErrorAction SilentlyContinue) -and (Confirm-Step 'Upgrade Node.js LTS with winget now?')) {
    & winget install -e --id OpenJS.NodeJS.LTS
    Fail 'Node.js upgrade finished. Open a NEW terminal and run setup.ps1 again.'
  }
  Fail "Node.js 22.18+ is required (found $nodeVersion). Upgrade from https://nodejs.org and run setup.ps1 again."
}
if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) { Fail 'npm was not found next to Node.js. Reinstall Node.js 22.18+ from https://nodejs.org.' }
Ok "Node.js $nodeVersion, npm $(& npm.cmd --version)"

# --- WSL2 (informational) --------------------------------------------------
Step 'Checking WSL2 (used by Docker Desktop by default)'
$old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
& wsl.exe --status *> $null
$wslCode = $LASTEXITCODE
$ErrorActionPreference = $old
if ($wslCode -eq 0) { Ok 'WSL2 is available.' }
else { Warn 'WSL2 is not available. Docker Desktop can still work with the Hyper-V backend; if Docker fails to start, install WSL2 as administrator with: wsl --install' }

# --- Docker ----------------------------------------------------------------
Step 'Checking Docker'
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Warn 'Docker CLI was not found.'
  if ((Get-Command winget -ErrorAction SilentlyContinue) -and (Confirm-Step 'Install Docker Desktop with winget now?')) {
    & winget install -e --id Docker.DockerDesktop
    if ($LASTEXITCODE -ne 0) { Fail 'winget could not install Docker Desktop. Install it manually from https://www.docker.com/products/docker-desktop/ and run setup.ps1 again.' }
    Fail 'Docker Desktop was installed. Sign out/in if Windows asks, start Docker Desktop, then run setup.ps1 again.'
  }
  Fail 'Docker Desktop is required. Install it from https://www.docker.com/products/docker-desktop/, start it, then run setup.ps1 again.'
}
if (-not (Test-Docker)) {
  Warn 'The Docker engine is not running.'
  $desktop = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
  if ((Test-Path $desktop) -and (Confirm-Step 'Start Docker Desktop now?')) {
    Start-Process $desktop
    for ($i = 0; $i -lt 45; $i++) { Start-Sleep -Seconds 2; if (Test-Docker) { break } }
  }
  if (-not (Test-Docker)) { Fail 'The Docker engine is not running. Start Docker Desktop (or the Docker service), wait until it says "Engine running", then run setup.ps1 again.' }
}
$dockerVersion = (& docker version --format '{{.Server.Version}}')
Ok "Docker engine $dockerVersion is running."

# --- Worker image ----------------------------------------------------------
Step 'Building the uncode-worker Docker image (GCC, G++, GDB, Python 3, OpenJDK, Node.js)'
& docker build -t uncode-worker $Runner
if ($LASTEXITCODE -ne 0) { Fail 'docker build failed. Read the build output above and fix runner/Dockerfile.' }
Ok 'Image uncode-worker built.'

Step 'Verifying installed tool versions inside the worker image'
& docker run --rm uncode-worker sh -c 'gcc --version | head -n1; g++ --version | head -n1; gdb --version | head -n1; python3 --version; javac -version 2>&1; java -version 2>&1 | head -n1; node --version'
if ($LASTEXITCODE -ne 0) { Fail 'A required tool is missing inside uncode-worker. Check runner/Dockerfile and rebuild.' }
Ok 'All seven required tools responded inside the container.'

# --- Project dependencies --------------------------------------------------
Step 'Installing project dependencies'
Write-Host '  Runner: no npm dependencies (uses Node.js built-ins only).'
Push-Location $Web
try {
  & npm.cmd install --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { Fail 'npm install failed in the web folder.' }
  Ok 'Web dependencies installed.'
  Step 'Building the web app (production build)'
  & npm.cmd run build
  if ($LASTEXITCODE -ne 0) { Fail 'npm run build failed in the web folder.' }
  Ok 'Production build created in web/.next.'
} finally { Pop-Location }

# --- Real test suite -------------------------------------------------------
Step 'Running the UNCODE test suite against the real Docker worker (this takes several minutes)'
Write-Host '  Covers execution for C, C++, Python, Java and JavaScript, the sandbox security controls and the GDB / Python / JDI debuggers.'
Push-Location $Runner
try {
  & node --test --test-concurrency=1
  if ($LASTEXITCODE -ne 0) { Fail 'Some tests failed. Read the failing test output above, fix the problem, then run setup.ps1 again.' }
} finally { Pop-Location }
Ok 'All tests passed.'

Write-Host "`nSetup verified." -ForegroundColor Green
Write-Host 'Next steps:'
Write-Host '  1. Start UNCODE:  powershell -ExecutionPolicy Bypass -File start.ps1   (Linux/macOS: sh start.sh)'
Write-Host '  2. Open http://127.0.0.1:3000 in your browser.'
Write-Host '  3. Check the Compilers page to see the live toolchain verification from inside the worker container.'
