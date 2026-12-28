# Downloads and prepares the portable toolchains UNCODE runs on Windows:
#   tools/python  - Python 3.12.10 embeddable package
#   tools/jdk     - Eclipse Temurin JDK 21.0.13.1+2
#   tools/mingw64 - WinLibs MinGW-w64 GCC 16.2.0 + GDB 18.1
#   tools/jdbg    - JavaDbg debug driver compiled with the bundled javac
# No administrator rights, PATH changes or installers are used; everything stays inside tools/.
param(
    [string]$TargetDir = (Join-Path $PSScriptRoot '..\tools')
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not (Test-Path $TargetDir)) { New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null }
$TargetDir = (Resolve-Path $TargetDir).Path
$dl = Join-Path $TargetDir '_dl'
if (-not (Test-Path $dl)) { New-Item -ItemType Directory -Force -Path $dl | Out-Null }

$downloads = @(
    @{ Name = 'python.zip'; Url = 'https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip' },
    @{ Name = 'jdk.zip'; Url = 'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip' },
    @{ Name = 'mingw.zip'; Url = 'https://github.com/brechtsanders/winlibs_mingw/releases/download/16.2.0posix-23.1.3-14.0.0-ucrt-r3/winlibs-x86_64-posix-seh-gcc-16.2.0-mingw-w64ucrt-14.0.0-r3.zip' }
)
foreach ($d in $downloads) {
    $file = Join-Path $dl $d.Name
    if (-not (Test-Path $file)) {
        Write-Host "Downloading $($d.Name)..."
        Invoke-WebRequest -Uri $d.Url -OutFile $file -UseBasicParsing
    }
}

# Python: the embeddable zip extracts flat into tools/python.
$py = Join-Path $TargetDir 'python'
if (-not (Test-Path (Join-Path $py 'python.exe'))) {
    if (Test-Path $py) { Remove-Item -Recurse -Force $py }
    Expand-Archive -Path (Join-Path $dl 'python.zip') -DestinationPath $py -Force
}

# JDK: zip contains a single top-level folder; flatten it into tools/jdk.
$jdk = Join-Path $TargetDir 'jdk'
if (-not (Test-Path (Join-Path $jdk 'bin\javac.exe'))) {
    $tmp = Join-Path $dl 'jdk-extract'
    if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
    Expand-Archive -Path (Join-Path $dl 'jdk.zip') -DestinationPath $tmp -Force
    if (Test-Path $jdk) { Remove-Item -Recurse -Force $jdk }
    $inner = Get-ChildItem -Path $tmp -Directory | Select-Object -First 1
    if (-not $inner) { throw 'jdk.zip did not contain a folder' }
    Move-Item -Path $inner.FullName -Destination $jdk
    Remove-Item -Recurse -Force $tmp
}

# MinGW: zip contains mingw64/; keep tools/mingw64.
$mingw = Join-Path $TargetDir 'mingw64'
if (-not (Test-Path (Join-Path $mingw 'bin\gcc.exe'))) {
    $tmp = Join-Path $dl 'mingw-extract'
    if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
    Expand-Archive -Path (Join-Path $dl 'mingw.zip') -DestinationPath $tmp -Force
    if (Test-Path $mingw) { Remove-Item -Recurse -Force $mingw }
    $inner = Join-Path $tmp 'mingw64'
    if (-not (Test-Path $inner)) { $inner = (Get-ChildItem -Path $tmp -Directory | Select-Object -First 1).FullName }
    Move-Item -Path $inner -Destination $mingw
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}

# GCC fails to link when the project path contains spaces because its default spec
# expands "%s" into multiple arguments. GDB uses an old Python that needs PYTHONHOME (set by the app).
$gcc = Join-Path $mingw 'bin\gcc.exe'
$gccVersionDir = Get-ChildItem -Path (Join-Path $mingw 'lib\gcc\x86_64-w64-mingw32') -Directory | Select-Object -First 1
if (-not $gccVersionDir) { throw 'MinGW gcc target folder not found' }
$specsPath = Join-Path $gccVersionDir.FullName 'specs'
$dumped = (& $gcc -dumpspecs) -join "`n"
if ($dumped -notmatch '%:if-exists\(default-manifest\.o\)') {
    $patched = $dumped -replace '%:if-exists\(default-manifest\.o%s\)', '%:if-exists(default-manifest.o)'
    [System.IO.File]::WriteAllText($specsPath, $patched)
}

# Compile the JDI driver with the bundled javac.
$jdbg = Join-Path $TargetDir 'jdbg'
if (-not (Test-Path $jdbg)) { New-Item -ItemType Directory -Force -Path $jdbg | Out-Null }
$src = Join-Path $repo 'server\drivers\JavaDbg.java'
$javac = Join-Path $jdk 'bin\javac.exe'
& $javac -d $jdbg $src
if ($LASTEXITCODE -ne 0 -or -not (Test-Path (Join-Path $jdbg 'JavaDbg.class'))) { throw 'JavaDbg driver failed to compile' }

# Verify the toolchains respond, then remove download archives.
Write-Host ('Python: ' + ((& (Join-Path $py 'python.exe') --version) -join ' '))
Write-Host ('javac:  ' + ((& $javac -version 2>&1) -join ' '))
Write-Host ('gcc:    ' + (((& $gcc --version) | Select-Object -First 1) -join ' '))
if (-not (Test-Path (Join-Path $mingw 'bin\gdb.exe'))) { throw 'gdb.exe not found in MinGW package' }
Remove-Item -Recurse -Force $dl
Write-Host "Toolchains are ready in $TargetDir"
