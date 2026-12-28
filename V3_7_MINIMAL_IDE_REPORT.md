# UNCODE V3.7 — Minimal IDE Completion Report

Date: 2026-12-28
Machine tested on: Windows 11 x64 (Windows_NT 10.0.26300), Node.js v24.20.0, npm 11.19.0
Project folder: `C:\Users\VARUN REDDY\Documents\Qoder\2026-12-27\fea79d28\uncode` (path contains spaces)

Status labels used in this report:

- **PASS** — executed during this session and the observed result is recorded below.
- **NOT TESTED** — implemented but not exercised in a way that proves it.
- **NOT SUPPORTED** — deliberately out of scope; shown honestly as a limitation.

## 1. Request and what was built

The user rejected the previous Docker-based, multi-page application ("Unexpected response from runner
(HTTP 404) ... I want only to switch in between languages and debugging, terminal and run and all this
should be inside app itself not outside not docker or something") and answered:

- Languages: C, Python, Java — **no Docker, everything built into the app** (JavaScript was kept from
  the earlier starter set as a fourth language).
- Features: **Minimal IDE only** — code editor with a language switcher, Run, Debug, Terminal.
  Google login, accounts, workspace, history, compilers page and LSP were removed.

V3.7 is therefore a single local application:

- One Node.js process (`node web/server.mjs`) listens on `127.0.0.1:3000` only, serves the Next.js UI
  and answers `/api/*` itself. No Docker, no runner service, no second port for the app.
- Compilers, runtimes and debuggers are bundled inside the app folder in `tools/` and are launched as
  child processes by the app: Python 3.12.10 (embeddable), Eclipse Temurin JDK 21.0.13.1+2, WinLibs
  MinGW-w64 GCC/G++ 16.2.0 with GDB 18.1, the Node.js runtime already running the app (v24.20.0), and
  the Java debug driver compiled into `tools/jdbg/JavaDbg.class`.
- The UI is one page: header (UNCODE, Language dropdown, file name, tool versions, Stop on entry, Run,
  Debug, Terminal), Monaco editor with gutter breakpoints, output dock (Stdin box, Stop, log), terminal
  dock (live output, `cd`, history, Stop, Clear), and a Debugger sidebar (status, Continue, Step over,
  Step into, Step out, Stop, breakpoints, Call stack, Variables tree, Watches).

## 2. Architecture (files)

| File | Role |
| --- | --- |
| `package.json` | root scripts: `npm start` → `node web/server.mjs`, `npm run build` → `npm --prefix web run build` |
| `web/server.mjs` | single HTTP server on `127.0.0.1:3000`; `/api/*` handled by `server/api.ts`, everything else by Next.js |
| `server/api.ts` | JSON/NDJSON endpoints: `/api/health`, `/api/tools`, `/api/run`, `/api/stop`, `/api/debug/{start,cmd,poll,stop}`, `/api/term/exec` (streaming NDJSON), `/api/term/stop` |
| `server/run.ts` | compile + run in a fresh temp folder per job; limits: code 200 KB, stdin 100 KB, timeout 1–60 s (default 15 s), output 1 MB, 4 concurrent jobs; returns `status` (`success`, `compile_error`, `runtime_error`, `timeout`, `stopped`, `output_limit`, `error`) |
| `server/debug.ts` + `server/drivers/gdbdrv.py` | C debugging via GDB/MI |
| `server/drivers/pydbg.py` | Python debugging via `bdb` |
| `server/drivers/JavaDbg.java` | Java debugging via JDI (`tools/jdbg/JavaDbg.class`, auto-compiled on startup if missing) |
| `server/drivers/jsdbg.mjs` | JavaScript debugging via the Node inspector (port 9229) |
| `server/terminal.ts` | PowerShell (`-NoLogo -NoProfile -NonInteractive -Command`) one command per request; streams output; `cd` handled server-side; 60 s limit, 1 MB cap, 4 concurrent |
| `server/tools.ts` | locates bundled toolchains in `tools/`, builds the child environment, reports availability/versions |
| `web/app/page.tsx` | the whole IDE UI |
| `web/app/components/CodeEditor.tsx` | Monaco wrapper (glyph margin gutter breakpoint click, current-line highlight) |
| `scripts/fetch-tools.ps1` | downloads, extracts, patches and verifies the bundled toolchains into `tools/` |
| `scripts/e2e/cdp.mjs`, `scripts/e2e/e2e-ide.mjs` | headless-Chrome end-to-end UI verification used for this report |

Debug drivers speak the same protocol: raw program output on stdout, plus `\x1e{json}` events (`ready`,
`stopped {reason, stack, watches}`, `message`, `exit`) and server-added `closed`. Only one debug session
is active at a time.

## 3. Bundled toolchains verified (PASS)

| Tool | Version observed |
| --- | --- |
| Python (`tools/python/python.exe`) | Python 3.12.10 |
| Java (`tools/jdk/bin/javac.exe`, `java.exe`) | javac 21.0.13.1 (Temurin 21.0.13.1+2) |
| C (`tools/mingw64/bin/gcc.exe`) | gcc.exe (MinGW-W64 x86_64-ucrt-posix-seh, built by Brecht Sanders) 16.2.0 |
| GDB (`tools/mingw64/bin/gdb.exe`) | 18.1 |
| JavaScript | Node.js v24.20.0 (`process.execPath`) |

`GET /api/tools` on the running server reported all four languages available with those versions.

Windows-specific fixes that are part of this build:

- GCC's `specs` file in `tools/mingw64` is patched (`%:if-exists(default-manifest.o%s)` →
  `%:if-exists(default-manifest.o)`) so linking works in paths containing spaces.
- GDB 18.1 gets `PYTHONHOME=<uncode>/tools/mingw64` in its child environment (only for GDB).
- `JavaDbg.class` is compiled with the bundled `javac` if it is missing (`ensureJavaDbg()`).

## 4. Verification executed

### 4.1 Clean install and production build (PASS)

    npm --prefix web ci
    → added 52 packages, and audited 59 packages in 50s; found 0 vulnerabilities

    npm --prefix web run build
    → Next.js 16.5.3 (Turbopack) — Compiled successfully in 5.7s, TypeScript finished in 1285ms,
      static pages generated 3/3, routes: `/` and `/_not-found`

The zip's `web/package-lock.json` was synced (`npm install --package-lock-only`); the xterm/lsp/pty
packages from the Docker-era UI are gone from it.

### 4.2 Server start and smoke test (PASS)

`node web/server.mjs` printed `UNCODE is running at http://127.0.0.1:3000`. Listening sockets observed
after the run: only `127.0.0.1:3000` (no 9229 or 9337 left open).

- `GET /api/health` → `{"ok":true}`
- `GET /` → HTTP 200
- `POST /api/run` Python `a=5; b=7; print(a+b)` → `status:"success", stdout:"12\r\n", exitCode:0`
- `POST /api/term/exec` `echo hi-stream` → NDJSON: `{"type":"chunk","stream":"out","text":"hi-stream\r\n"}` then `{"type":"done","cwd":"...\\uncode","stdout":"hi-stream\r\n","stderr":"","exitCode":0,"timedOut":false,"stopped":false,"overflow":false}`

### 4.3 API edge cases (PASS)

| Request | Observed response |
| --- | --- |
| `POST /api/run` C `return nope;` | `status:"compile_error"`, `stage:"compile"`, GCC error text on stderr, `exitCode:1` |
| `POST /api/run` Python `print(1/0)` | `status:"runtime_error"`, `ZeroDivisionError: division by zero` on stderr |
| `POST /api/run` Python `time.sleep(10)` with `timeout:1` | `status:"timeout"`, `ms:1912` |
| `POST /api/run` `language:"ruby"` | HTTP 400 `{"error":"Language must be one of: c, python, java, javascript"}` |
| `POST /api/run` `{}` | HTTP 400 `{"error":"Invalid id"}` |
| `POST /api/term/exec` blank command | HTTP 400 `{"error":"Type a command to run"}` |
| `POST /api/term/exec` `cd no-such-dir-xyz` | `stderr:"cd: no such directory: no-such-dir-xyz\n"`, `exitCode:1`, cwd unchanged |
| `POST /api/term/exec` with a non-existent `cwd` | command runs in the app folder instead (documented fallback), HTTP 200 |
| `POST /api/term/stop` unknown id | HTTP 200 `{}` |

Earlier in development the same API was exercised for all four languages' debug sessions and for the
terminal's 60 s timeout, 1 MB output cap, concurrency limit (429) and stop behavior; the full UI run
below re-verified the user-facing paths.

### 4.4 Browser end-to-end UI test (PASS — 40/40)

Executed after the clean `npm ci` + build against the restarted server:

    node scripts/e2e/e2e-ide.mjs
    SUMMARY: 40/40 checks passed
    CONSOLE ERRORS: []
    EXIT=0

Headless Chrome (`--headless=new`) driven over the Chrome DevTools Protocol with real mouse clicks and
keyboard input (`Input.insertText`, `Input.dispatchKeyEvent`), viewport 1440×900, no npm test
dependencies (uses Node 24's built-in WebSocket). Checks that passed:

- **Initial load:** C selected by default; header shows `gcc.exe` and `debugger: GDB`; Monaco rendered
  code lines.
- **Run, all four languages:** typed `7` into Stdin via keyboard; C, Python, Java and JavaScript each
  showed `Running main.<ext>`, `sum = 12`, `Program exited with code 0`, and the header switched to the
  matching file and tool version (`Python 3.12.10`, `javac 21`, `Node inspector`) on language change.
- **C debug:** clicking the gutter on line 7 added a breakpoint dot; Debug paused at `main.c:7`;
  Variables showed `a=5`, `b=7`; watch `a + b` evaluated to `12`; Step over moved to `main.c:8` with
  `sum=12`; Continue completed with `sum = 12`, exit 0. Tick **Stop on entry** in the header before
  starting → paused at entry → Continue hit line 7 breakpoint → Continue finished → checkbox cleared
  after the session. Second gutter click removed the breakpoint dot.
- **Python debug:** gutter breakpoint on line 3 → paused at `main.py:3` with `a=5`, `b=7`; Step over →
  `main.py:4` with `total=12`; Continue completed with `sum = 12`, exit 0.
- **Java debug:** gutter breakpoint on line 9 → paused at `Main.java:9`; Step over → `Main.java:10`
  with `sum=12`; Continue completed with `sum = 12`, exit 0.
- **JavaScript debug:** gutter breakpoint on line 6 → paused at `main.js:6` with `a=5`, `b=7`; Step
  over → `main.js:7` with `sum=12`; Continue completed with `sum = 12`, exit 0.
- **Terminal:** shows the warning that commands run on this computer with your user account (not
  sandboxed); starts in the app folder (`...\uncode`); `echo hello-from-ui` printed its output;
  `cd tools` updated the prompt to `...\uncode\tools`; `python --version` then printed `Python 3.12.10`;
  a long-running Python command printed `started` live and **Stop** produced `[Stopped by user]`;
  ArrowUp recalled the previous command.
- **Console:** zero browser console errors or exceptions.

Screenshots captured during the run (in the OS temp folder `uncode-e2e/`): `ide-00-initial.png`,
`ide-01-c-debug.png`, `ide-02-py-debug.png`, `ide-03-java-debug.png`, `ide-04-js-debug.png`,
`ide-05-terminal.png`.

### 4.5 `scripts/fetch-tools.ps1` restore test (PASS)

Run into a temporary target folder whose path contains spaces (the same pattern as the project path):
downloaded the three archives, extracted them, flattened the JDK, patched GCC specs, compiled
`JavaDbg.class` with the bundled `javac`, verified Python 3.12.10, javac 21.0.13.1, GCC 16.2.0, GDB
18.1 (with `PYTHONHOME`), then removed the downloads. In the restored folder GCC compiled a C program
that printed `sum = 12`, Python printed `py-ok`, and `JavaDbg.class` was produced. The temporary folders
were deleted afterwards. The app itself was not rebuilt from that temporary copy; it is verified against
the bundled `tools/` in the project folder.

## 5. Defects found during V3.7 and fixed

- `termExec` initially returned a bare result instead of the `[status, body]` tuple — fixed; verified by
  API and UI tests.
- JavaScript starter used `readline`, which silently dropped stdin without a trailing newline; changed
  to `fs.readFileSync(0, 'utf8')`; verified with stdin `7` → `sum = 12`.
- **Stop on entry** existed only inside the sidebar shown while debugging, so it could not be set before
  starting; moved to the header, disabled while a session is active; verified by the e2e test.
- Terminal output was buffered until the command exited, so long-running commands showed nothing until
  done; `/api/term/exec` now streams NDJSON chunks, the UI renders them live, and Stop still kills the
  process tree; verified by the live `started` + Stop check.
- Output-cap stream path could emit a partial chunk past the 1 MB limit; it now slices only the room
  left before killing.

## 6. Removed from the repo (working tree, in V3.7)

- `runner/` entirely (Docker runner, Dockerfile, its tests, old copies of drivers, SQLite db,
  LSP, terminal pty broker, Google OAuth, projects/store).
- `setup.ps1`, `setup.sh`, `start.ps1`, `start.sh`, `TEST_C.md`, `TEST_JAVA.md`, `TEST_PYTHON.md`.
- Web pages/routes that are no longer part of the minimal IDE: `web/app/editor`, `debug`, `terminal`,
  `workspace`, `compilers`, and their components/libs (`Header.tsx`, `OutputPanel.tsx`,
  `TerminalPanel.tsx`, `theme.tsx`, `compare.ts`, `diagnostics.ts`, `lib.ts`, `lsp.ts`).
- `tools/_dl/` (downloaded archives, about 471 MB).

Kept unchanged: `V1_REPORT.md`, `V3.1_AUDIT.md`–`V3.3_AUDIT.md`, `V3_1_…`–`V3_6_…` reports and audits.
`V3_5_COMPLETION_REPORT.md` md5 `a2287fd7cd1c7eeca58ee4273f9d4af4` was re-checked after the cleanup.
Note that those V3.4–V3.6 reports describe the retired Docker architecture; the runner tests and
browser suites they cite are no longer part of this repository and were **not** re-run.

## 7. Known limitations (honest)

- **Not sandboxed — NOT SUPPORTED as isolation.** Programs, debug sessions and terminal commands run
  directly on this Windows computer under the logged-in user's account. They can access files that
  account can access. The terminal shows this warning in the UI and the README states it.
- **Local single-user only.** The server binds `127.0.0.1` and has no authentication; it must not be
  exposed to the internet as-is.
- **Windows only.** Toolchains are Windows x64 binaries.
- **Terminal is non-interactive.** One command at a time, PowerShell, no stdin forwarding to programs
  (no REPLs, `more`, password prompts). Use the Stdin box for program input.
- **One debug session at a time.** Starting a new session stops the previous one; JavaScript debugging
  uses fixed inspector port 9229.
- **Debugger scope:** breakpoints (with gutter toggle), stop on entry, continue, step over / into / out,
  call stack, variables, watches. Editing variable values is not supported.
- **Single-file programs.** Each language has one editor buffer (`main.c`, `main.py`, `Main.java`,
  `main.js`); there is no file explorer or project workspace.
- **Default program timeout is 15 s** (configurable per request 1–60 s). The terminal runs one command
  at a time with a 60 s limit and 1 MB output cap.
- **`tools/` is not in git or the small zip** (1.3 GB). It is present on this computer; elsewhere it is
  restored with `scripts/fetch-tools.ps1`, which was tested as described in 4.5.
- **Test coverage:** the e2e suite is one script covering the default starter programs and the flows
  listed in 4.4; Step into/Step out, non-default code edits, call-stack frame switching and the debugger
  STOP button mid-session were exercised in earlier development runs but are not re-checked by
  `scripts/e2e/e2e-ide.mjs`.
- **CI workflow** (`.github/workflows/ci.yml`) was updated to Windows + Node 24 + `npm --prefix web ci`
  + `npm --prefix web run build`, but it has not yet run on GitHub Actions (not pushed at the time of
  this report); the same two commands passed locally.

## 8. Deployment status

**Not deployed publicly.** No hosting credentials or account authorisation were available to this
session, and the previous Vercel attempt was never completed. In addition, this build is a local
application that starts bundled Windows executables and a shell terminal from `tools/` next to the
server, which a serverless static frontend host such as Vercel cannot run. The app is intended to run
on the user's computer via `npm start` at <http://127.0.0.1:3000>.

## 9. How to run (verified sequence)

From `uncode/` on this computer:

    npm --prefix web ci          # only needed after node_modules is missing
    npm --prefix web run build   # only needed after source changes or a fresh install
    npm start                    # http://127.0.0.1:3000

Optional e2e (needs Google Chrome installed and the server running):

    node scripts/e2e/e2e-ide.mjs

If `tools/` is missing:

    powershell -ExecutionPolicy Bypass -File scripts\fetch-tools.ps1
