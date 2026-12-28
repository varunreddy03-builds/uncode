# UNCODE

A minimal, self-contained coding IDE for Windows: write **C**, **Python**, **Java** or **JavaScript** in one
window, then **Run** it, **debug** it with breakpoints, step controls, variables and watches, and use an
in-app **Terminal**. Everything runs from this folder on `http://127.0.0.1:3000`.

No Docker. No accounts, cloud, AI or external API keys. The compilers, runtimes and debuggers are bundled
in `tools/` inside the app folder and are started by the app itself.

The earlier Docker-based V3.5/V3.6 project files are kept only as historical reports (`V3_*.md`). Their
runner, setup scripts and web pages were removed in V3.7.

## Requirements

- Windows 10/11 (x64)
- Node.js 24 or newer (`node -v`), with npm
- The `tools/` folder (already present in this checkout/zip extraction companion; see
  [Restoring toolchains](#restoring-toolchains) if it is missing)

No administrator rights, PATH edits or system-wide installs are needed.

## Start

From this folder (`uncode/`), the first time:

    npm --prefix web install
    npm --prefix web run build

Then start the app:

    npm start

Open <http://127.0.0.1:3000>. `npm start` runs `node web/server.mjs`, a single process that serves the
Next.js UI and the `/api/*` engine on `127.0.0.1` only.

## Using the IDE

- **Language** dropdown: switch between C (`main.c`), Python (`main.py`), Java (`Main.java`) and
  JavaScript (`main.js`). Each language keeps its own code and breakpoints; work is autosaved in the browser.
- **▶ Run** (or `Ctrl+Enter`): compiles/runs the current program with the bundled toolchain. Send program
  input in the **Stdin** box. Shows stdout/stderr, compile errors, exit code, runtime errors, time limits
  (15 s) and output limits (1 MB). **■ Stop** cancels a running program.
- **Debug**: click in the gutter next to a line number to toggle a breakpoint, optionally tick
  **Stop on entry**, then press **Debug**. When paused the right-hand panel shows:
  - **Continue**, **Step over**, **Step into**, **Step out**, **Stop**
  - **Call stack** (select a frame to inspect it)
  - **Variables** (expandable tree)
  - **Watches** (add/remove expressions; evaluated while paused)

  Debuggers: GDB 18.1 for C, Python `bdb` driver for Python, JDI driver (`tools/jdbg`) for Java, and the
  Node inspector for JavaScript. A breakpoint, step and variable inspection were verified in the UI for
  all four languages.
- **Terminal** tab: run shell commands (Windows PowerShell) inside the app with live output. Shows the
  current folder; `cd` changes it (kept between commands). One command runs at a time, non-interactively;
  commands are stopped after 60 s or with **Stop**. The bundled `gcc`, `gdb`, `python`, `javac`, `java`
  and `node` are available on the terminal's PATH. Interactive prompts are not supported.

## Bundled toolchains (`tools/`)

| Tool | Version | Path |
| --- | --- | --- |
| Python (embeddable, x64) | 3.12.10 | `tools/python/python.exe` |
| Eclipse Temurin JDK | 21.0.13.1+2 LTS | `tools/jdk/bin/{java,javac}.exe` |
| WinLibs MinGW-w64 (UCRT) | GCC/G++ 16.2.0, GDB 18.1 | `tools/mingw64/bin/{gcc,g++,gdb}.exe` |
| Java debug driver (JDI) | compiled from `server/drivers/JavaDbg.java` | `tools/jdbg/JavaDbg.class` |
| Node.js | whatever `node` runs the app (24.20.0 here) | `process.execPath` |

`tools/` is about 1.3 GB, so it is excluded from git and from the small source zip. On this computer it
is already populated. Windows-specific details handled by the app:

- MinGW GCC's `specs` file is patched (removing `%s` from the default-manifest rule) so linking works
  even when the project path contains spaces (like this folder's path).
- GDB 18.1 embeds an old Python and needs `PYTHONHOME=tools/mingw64`; the server sets that only for GDB.
- `tools/jdbg/JavaDbg.class` is compiled automatically on startup with the bundled `javac` if missing.

### Restoring toolchains

If `tools/` is missing (for example after unzipping the small source archive elsewhere), run from the
project folder:

    powershell -ExecutionPolicy Bypass -File scripts\fetch-tools.ps1

The script downloads the three official archives (Python, Temurin JDK, WinLibs MinGW — about 485 MB),
extracts them into `tools/`, patches the GCC specs file, compiles `JavaDbg.class`, checks the versions and
removes the downloads. No admin rights are used. The script was tested into a folder whose path contains
spaces and the resulting GCC, Python, javac and GDB were run successfully.

Download URLs used:

- Python 3.12.10 embeddable: <https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip>
- Temurin 21.0.13.1+2: <https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip>
- WinLibs GCC 16.2.0 (posix-seh, UCRT r3): <https://github.com/brechtsanders/winlibs_mingw/releases/download/16.2.0posix-23.1.3-14.0.0-ucrt-r3/winlibs-x86_64-posix-seh-gcc-16.2.0-mingw-w64ucrt-14.0.0-r3.zip>

## How it works

- `web/server.mjs` — single Node process on `127.0.0.1:3000`; handles `/api/*` with the engine and
  everything else with the prebuilt Next.js UI.
- `server/api.ts` — JSON/NDJSON API: `/api/health`, `/api/tools`, `/api/run`, `/api/stop`,
  `/api/debug/{start,cmd,poll,stop}`, `/api/term/exec` (streaming NDJSON chunks + final `done`),
  `/api/term/stop`.
- `server/run.ts` — compiles and runs programs in a fresh folder under the OS temp directory with limits
  (code 200 KB, stdin 100 KB, 15 s default timeout, 1 MB output, 4 concurrent jobs).
- `server/debug.ts` + `server/drivers/` — one debug session at a time via `gdbdrv.py` (GDB/MI),
  `pydbg.py` (bdb), `JavaDbg.java` (JDI) and `jsdbg.mjs` (Node inspector on port 9229).
- `server/terminal.ts` — runs one PowerShell command per request with live output streaming, 60 s limit,
  1 MB output cap, 4 concurrent commands.
- `server/tools.ts` — locates the bundled toolchains, prepares the clean child environment and checks
  tool availability.
- `web/app/page.tsx`, `web/app/components/CodeEditor.tsx` — the IDE UI (Monaco editor, output, debugger
  panel, terminal).

## Limits and security notes (read this)

- **Not sandboxed.** Programs you run, debug or execute in the terminal run directly on this computer
  under your own Windows user account. They can read/write files your account can access. Only run code
  you trust. The terminal UI displays this warning.
- **Local, single-user only.** The server listens only on `127.0.0.1`. Do not expose it to the public
  internet: it has no authentication and executes arbitrary code and shell commands with your account.
- **Windows only.** The bundled toolchain layout is Windows x64.
- **Terminal is non-interactive.** It runs one command at a time with streaming output, supports `cd`,
  command history (ArrowUp/ArrowDown), Stop and Clear, but does not forward keyboard input to running
  programs (no REPLs or password prompts). Use the Stdin box for program input.
- **One debug session at a time.** Starting a new debug session stops the previous one; the JavaScript
  debugger uses the fixed inspector port 9229.
- **Debugger scope:** breakpoints, stop on entry, continue, step over/into/out, call stack, variables,
  watches and expression evaluation (C/Python/Java/JavaScript); editing variables is not supported.
- **No public deployment.** No hosting provider is configured; the app is meant to run locally.
- Reports `V3_4_COMPLETION_REPORT.md`, `V3_5_COMPLETION_REPORT.md` and `V3_6_*` describe the earlier
  Docker architecture and are kept unchanged for history; they do not describe this build.

## Verification summary (V3.7)

- API-level checks for Run (C/Python/Java/JavaScript with stdin, compile error, runtime error, timeout)
  and Debug (all four languages: breakpoint, variables, watch, step, continue, exit) passed.
- **Browser end-to-end test** (`scripts/e2e/e2e-ide.mjs`, headless Chrome, real mouse/keyboard events
  through CDP; run with `node scripts/e2e/e2e-ide.mjs` while the server is running, needs Google Chrome):
  40/40 checks passed after a clean `npm ci` + build — all four languages Run, all four languages debug
  with gutter breakpoint, stop on entry, step over, variables, watch, call stack, continue; terminal
  commands, `cd`, Python version, live output, Stop and history; zero console errors. Screenshots were
  captured during the run.
- `scripts/fetch-tools.ps1` was executed into a temporary folder whose path contains spaces and the
  extracted GCC, Python, javac, GDB and JavaDbg were verified.
- `npm --prefix web ci` (0 vulnerabilities) and `npm --prefix web run build` succeed; the production
  server was started and exercised through the UI.

See `V3_7_MINIMAL_IDE_REPORT.md` for details.
