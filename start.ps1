#Requires -Version 5.1
# Starts the UNCODE runner (127.0.0.1:4000) in the background and the web app in production mode (127.0.0.1:3000).
$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
$Runner = Join-Path $Root 'runner'
$Web = Join-Path $Root 'web'

function Step([string]$msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Ok([string]$msg) { Write-Host "  OK  $msg" -ForegroundColor Green }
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
function Test-Health {
  try { $r = Invoke-RestMethod -Uri 'http://127.0.0.1:4000/health' -TimeoutSec 2; return ($r.ok -eq $true) } catch { return $false }
}
function Test-LocalPort([int]$Port) {
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $client.Connect('127.0.0.1', $Port)
    $client.Close()
    return $true
  } catch { return $false }
}

Step 'Checking dependencies'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'Node.js is missing. Run setup.ps1 first.' }
& node -e 'const m=/^(\d+)\.(\d+)/.exec(process.versions.node);process.exit(+m[1]>22||(+m[1]===22&&+m[2]>=18)?0:1)'
if ($LASTEXITCODE -ne 0) { Fail 'Node.js 22.18+ is required. Run setup.ps1 first.' }
if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) { Fail 'npm is missing. Reinstall Node.js 22.18+.' }
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { Fail 'Docker is missing. Run setup.ps1 first.' }
if (-not (Test-Docker)) {
  $desktop = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
  if ((Test-Path $desktop) -and (Confirm-Step 'The Docker engine is not running. Start Docker Desktop now?')) {
    Start-Process $desktop
    for ($i = 0; $i -lt 45; $i++) { Start-Sleep -Seconds 2; if (Test-Docker) { break } }
  }
  if (-not (Test-Docker)) { Fail 'The Docker engine is not running. Start Docker Desktop, wait until it says "Engine running", then run start.ps1 again.' }
}
$old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
& docker image inspect uncode-worker *> $null
$imageOk = ($LASTEXITCODE -eq 0)
$ErrorActionPreference = $old
if (-not $imageOk) { Fail 'The uncode-worker image is missing. Run setup.ps1 (or: docker build -t uncode-worker runner).' }
if (-not (Test-Path (Join-Path $Web 'node_modules'))) { Fail 'Web packages are missing. Run setup.ps1 first.' }
if (-not (Test-Path (Join-Path $Web '.next\BUILD_ID'))) { Fail 'The web production build is missing. Run setup.ps1 first (it runs npm run build).' }
Ok 'Node.js, Docker, uncode-worker image and web build are ready.'

$runnerProc = $null
$runnerLog = Join-Path $env:TEMP 'uncode-runner.out.log'
$runnerErr = Join-Path $env:TEMP 'uncode-runner.err.log'

if (Test-Health) {
  Ok 'Runner is already running on http://127.0.0.1:4000 (reusing it).'
} else {
  Step 'Starting the runner on http://127.0.0.1:4000'
  if (Test-LocalPort 4000) { Fail 'Port 4000 is in use by another program. Stop it, then run start.ps1 again.' }
  $runnerProc = Start-Process -FilePath 'node' -ArgumentList 'server.ts' -WorkingDirectory $Runner -WindowStyle Hidden -PassThru -RedirectStandardOutput $runnerLog -RedirectStandardError $runnerErr
  $healthy = $false
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 300
    if ($runnerProc.HasExited) { break }
    if (Test-Health) { $healthy = $true; break }
  }
  if (-not $healthy) {
    if ($runnerProc -and -not $runnerProc.HasExited) { Stop-Process -Id $runnerProc.Id -Force -ErrorAction SilentlyContinue }
    $detail = ''
    if (Test-Path $runnerLog) { $detail += (Get-Content $runnerLog -Tail 10 -ErrorAction SilentlyContinue | Out-String) }
    if (Test-Path $runnerErr) { $detail += (Get-Content $runnerErr -Tail 10 -ErrorAction SilentlyContinue | Out-String) }
    Fail "The runner did not become healthy on http://127.0.0.1:4000.`n$detail"
  }
  Ok 'Runner is healthy (http://127.0.0.1:4000).'
}

if (Test-LocalPort 3000) {
  if ($runnerProc -and -not $runnerProc.HasExited) { Stop-Process -Id $runnerProc.Id -Force -ErrorAction SilentlyContinue }
  Fail 'Port 3000 is already in use. If UNCODE is already open, visit http://127.0.0.1:3000; otherwise stop the other program and run start.ps1 again.'
}

Write-Host "`nUNCODE is starting. Open http://127.0.0.1:3000 in your browser. Press Ctrl+C to stop." -ForegroundColor Green
try {
  Set-Location $Web
  & npm.cmd run start
} finally {
  if ($runnerProc -and -not $runnerProc.HasExited) {
    Stop-Process -Id $runnerProc.Id -Force -ErrorAction SilentlyContinue
    Write-Host 'Runner stopped.'
  }
}
