# UNCODE V3.6

A local, single-user development environment for **C, C++, Python, Java and JavaScript**:
project dashboard, Monaco editor with project explorer, tabs, split view and language intelligence,
compiler/runner, interactive program console, an isolated project shell, debuggers for all five
languages, and a compiler/runtime manager.
Every program is compiled, executed, debugged and analysed inside isolated Docker containers built
from the `uncode-worker` image; uploaded code never runs on the host.
No AI, no external services, no API keys — everything runs on `127.0.0.1`.

## Requirements

- **Node.js 22.18 or newer** (24 recommended) with npm
- **Docker Desktop** (Windows/macOS) or **Docker Engine** (Linux), running
- Everything else lives in the Docker image — nothing else needs to be installed on the host:
  GCC 15.2 and G++ 15.2, Clang/Clang++ 21, GDB, Python 3.14 (with `pylsp`, jedi, pyflakes,
  pycodestyle, autopep8), OpenJDK 21 (default) and OpenJDK 25 (second version), Node.js 22,
  clangd, Eclipse JDT LS 1.64.0, TypeScript 5.9.3 and typescript-language-server 5.3.0.

## Setup

Windows (PowerShell):

    powershell -ExecutionPolicy Bypass -File setup.ps1

Linux / macOS / Git Bash:

    sh setup.sh

`setup` checks Node.js and Docker (asking permission before installing anything with winget), builds the
`uncode-worker` image, prints the versions of all tools from inside the container, installs the web
packages, runs the production build and runs the full test suite against the real Docker worker.

## Start

    powershell -ExecutionPolicy Bypass -File start.ps1     # Windows
    sh start.sh                                            # Linux / macOS / Git Bash

This starts the runner on `http://127.0.0.1:4000` (background, health-checked) and the web app in production
mode on `http://127.0.0.1:3000`. Both bind to `127.0.0.1` only.

## Pages

| Page | What it does |
| --- | --- |
| `/` **Projects (dashboard)** | Recent projects ordered by last opened time with language, file count and "Opened …" time; create a new project from a language template (C, C++, Python, Java, JavaScript); open, rename, delete and search projects; "Open scratch editor" for a file-less workspace |
| `/editor` | Monaco editor (bundled with its workers — no CDN) with project **explorer**, tabs with unsaved-change dots, **split view**, per-file **Find / Replace**, **Go to line**, minimap, word wrap, folding, bracket matching, auto-indent, font size / tab size, editor theme, layouts, optional auto-save, live **language intelligence**, **Problems** panel, stdin + **Output**, **Run**, **Compile** (no run), **Stop**, **Terminal** tab (interactive program console), draft recovery after a crash/reload, file history, project compiler/debugger settings, link to the debugger for the active file |
| `/debug` | Real debugging for all five languages: C and C++ via **GDB**, Python via **bdb**, Java via **JDI**, JavaScript via the **Node.js Inspector Protocol** — source breakpoints (gutter click), conditional and temporary breakpoints, hardware watchpoints (C/C++), continue, pause, step into / over / out, locals / closure / global scopes, arrays, pointers, objects, STL containers, call stack, threads (Java), async stack frames (JavaScript), watches, exception pause, runtime error / signal inspection, stop |
| `/terminal` | **Isolated project terminal**: a real `bash` session on a private PTY inside a throwaway Docker container holding a private copy of the project files (not a host shell) |
| `/workspace` | New project templates, stdin/expected-output test cases, export of editor files, optional local account (scrypt-hashed passwords) to save projects and execution history |
| `/compilers` | **Compiler & runtime manager**: detects every toolchain in the worker image, shows version and path, and verifies each one by compiling and running a real probe program |

### Project editor (`/editor`)

- **File explorer**: tree with nested folders, create file / folder, rename, move to folder, delete (with
  confirmation), upload files, drag-and-drop files or folders onto the explorer, name filter, project-wide
  text search with file and line results.
- **Tabs and layout**: multiple open tabs, close buttons, unsaved-change dots, per-file Monaco models,
  secondary **split view** editor, layouts (Default: explorer + editor + panel; Focus: editor only; Split: two
  editors side by side).
- **Editing**: syntax highlighting for all five languages, IntelliSense (completion), hover, signature help,
  go to definition (F12), find references (Shift+F12), rename symbol (F2), quick fix (Ctrl+.), format
  document (Shift+Alt+F), file outline (Ctrl+Shift+O), workspace symbol search, diagnostics with
  error/warning markers and the **Problems** list (Prev / Next, F8 / Shift+F8), find / replace, go to line,
  minimap toggle, word wrap, folding, bracket matching, auto-indent, font size, tab size, editor themes
  (auto, vs, vs-dark, hc-black, hc-light), auto-save.
- **Persistence and recovery**: Save all (`Ctrl+S`), auto-save 1.5 s after the last edit, unsaved draft
  recovery after a crash/reload, per-project editor state restoration, **file history** (browse saved
  versions of each file and restore one).
- **Project settings**: per-project compiler options (C/C++: standard, optimisation, warnings; Java:
  warnings) and debugger settings (stop on entry, idle timeout, session limit).

### Language intelligence

The editor starts the matching language server inside the Docker worker for the active project and shows
its name, version and state in the **Code intelligence** bar. If a server is unavailable the bar says so
and the language buttons are disabled; capabilities a server does not advertise are listed as
"Not supported by this server".

| Language | Language server | Served in the editor |
| --- | --- | --- |
| C / C++ | `clangd` | completion, hover, definition, references, rename, formatting, outline, workspace symbols, quick fix, diagnostics |
| Python | `pylsp` (python-lsp-server with jedi, pyflakes, pycodestyle, autopep8) | completion, hover, definition, references, rename, signature help, formatting (autopep8), outline, quick fix, diagnostics — `pylsp` does not advertise workspace symbols, so the editor disables that action with a reason |
| Java | Eclipse JDT LS 1.64.0 | completion, hover, definition, references, rename, signature help, formatting, outline, workspace symbols, quick fix, diagnostics |
| JavaScript | `typescript-language-server` 5.3.0 (TypeScript 5.9.3) | completion, hover, definition, references, rename, signature help, formatting, outline, workspace symbols, quick fix, diagnostics |

Language servers run in separate read-only containers with `--network=none` (768 MB memory, 1 GB for Java,
128 processes, 256 for Java, 50 MB output cap, 30 minute maximum lifetime). At most 2 sessions run at once
(the least recently used is stopped first). Diagnostics are merged into the Problems panel and shown as
squiggles in the editor.

### Debugging (`/debug`)

| Language | Debugger | Capabilities |
| --- | --- | --- |
| C | GDB (MI driver) | breakpoints (conditional, temporary), hardware watchpoints (write / read / access), step into / over / out, locals, globals, arrays, pointers, structs, expressions, watches, signals (SIGSEGV / SIGABRT), pause, continue, stop |
| C++ | GDB (MI driver) | same as C, plus `std::string`, `std::vector`, nested vectors, `std::map`, `std::set`, `std::unique_ptr` pretty-printed as children, and classes, inheritance and template fields listed as children |
| Python 3 | `bdb` tracer | breakpoints (conditional, temporary), step into / over / out, locals, globals, nested containers, expressions, watches, uncaught exception pause, pause, continue, stop, multiple sessions |
| Java 21 | JDI | breakpoints (conditional, temporary), step into / over / out, locals, `this`, static and instance fields, boxed values, arrays, objects, threads (list, switch frames, suspend via pause), watches and conditions in a safe expression subset, exceptions, pause, continue, stop |
| JavaScript | Node.js Inspector Protocol (V8) | breakpoints (conditional, temporary), step into / over / out, pause, locals / closure / global scopes, objects, arrays, watches, async/await callers shown as async stack frames, pause on uncaught / all / no exceptions, unhandled rejection pause, continue, stop |

Honest limitations:

- Java: the file you run must be named after its public class (`Main.java`), no packages.
- Java watches and breakpoint conditions accept a safe expression subset: literals, names, `this`,
  fields, static fields, array indexes and `length`, arithmetic, comparisons, `&&` / `||` / `!`, ternary
  and string `+` (`x`, `this.base`, `arr[1]`, `arr.length`, `counter > 500`). Method calls are not
  supported; unsupported expressions show "Cannot evaluate".
- Java arrays and objects are shown as their length/type in watches; expand the variable in the Variables
  panel to inspect elements and fields.
- C / C++ step out (GDB `finish`) stops at the call site; one more step over completes the assignment.
- C / C++ debug builds always use `-g -O0`; an optimisation level set on the project applies to normal
  builds, not to debug sessions.
- JavaScript: Pause interrupts at function calls and loop back-edges, so it cannot break a tight
  synchronous top-level loop — use Stop or the session timeout to end it.
- JavaScript: the Node inspector listens only on `127.0.0.1:9229` **inside** the network-isolated
  container; the port is never published.
- Python debugging uses the standard-library `bdb` tracer; uncaught exceptions pause the debugger with the
  failing frame so variables can be inspected.

### Interactive program console (editor Terminal tab)

The **Terminal** tab of the editor runs the active project file inside a Docker worker as an interactive
program console (it is **not** a shell): type stdin lines, see live stdout/stderr, process status and
elapsed time, exit code and the termination reason (exited / stopped / timed out / output limit / compile
error). Buttons: Start terminal, Ctrl+C (`SIGINT`), Stop, Clear. The execution timeout is selectable
(5–600 s, default 300 s), output is capped at 1 MB per session, the session is ended after 120 s idle,
and up to 4 sessions can run at once (each listed as its own tab with preserved output).

### Isolated project terminal (`/terminal`)

A separate terminal subsystem: a real `bash` shell on a private PTY inside a throwaway Docker container,
started by picking a project and choosing **Start terminal**. Each session gets its own container, a
private writable copy of the project files at `/w` (changes are discarded when the session ends and are
never written back to the saved project), its own process table, working directory and environment
variables. Multiple tabs (up to 4 sessions), output is rendered with xterm.js, stdin / stdout / stderr and
exit status are streamed live, the terminal size is forwarded to the container PTY, Ctrl+C sends SIGINT to
the foreground process, Ctrl+D ends the shell, Clear clears scrollback, Stop ends the session and removes
the container.

Environment (also shown on the page under "Terminal environment documentation"):

- **Not your computer's terminal**: `--network=none` (no network at all), `--read-only` root filesystem,
  user `nobody` (65534), `--cap-drop=ALL`, `--security-opt=no-new-privileges`, no Docker socket, no host
  files or credentials mounted, no `sudo`.
- **Limits**: 1 CPU, 512 MB memory, 64 processes, 10 MB maximum file size, 64 MB `/tmp`, 1 MB output and
  1 MB input per session, idle timeout (default 900 s, 5–3600 s) and total session limit (default 3600 s,
  10–3600 s), at most 4 concurrent sessions.
- **Available commands** (from the image): shells `bash`, `sh`; coreutils (`ls`, `cat`, `cp`, `mv`, `rm`,
  `mkdir`, `touch`, `chmod`, `pwd`, `head`, `tail`, `sort`, `uniq`, `wc`, `cut`, `tr`, `tee`, `sleep`,
  `date`, `env`, `whoami`, `id`, `uname`, `seq`, `base64`, `sha256sum`, `find`, `xargs`, `diff`, `timeout`,
  `dd`, `mktemp`, `dirname`, `basename`, `ps`, `kill`, `pkill`, …); text tools (`grep`, `sed`, `awk`,
  `tar`, `gzip`, `which`, `man`); compilers and binutils (`gcc`, `g++`, `clang`, `clang++`, `ld`, `as`,
  `objdump`, `nm`, `strings`, `gdb`, `clangd`); runtimes (`python3`, `pylsp`, `node`, `npm`, `npx`, `tsc`,
  `typescript-language-server`, `java`, `javac`, `javap`, `jar`).
- **Not installed**: `make`, `git`, `pip3`, `zip`, `unzip`, `vim`, `nano`, `less`, `strace`, `sudo`,
  `ssh`, `htop`, `killall`, `file`.
- **Cannot connect anywhere**: `curl` and `wget` exist in the image, but the container has no network
  interface.

### Compiler & runtime manager (`/compilers`)

The page shows the worker image (id, creation time, size) and 17 checks: 8 toolchains grouped by
language (GCC, Clang; G++; Clang++; CPython; OpenJDK 21 and OpenJDK 25; Node.js) and the 5 debuggers and
4 language servers. Each toolchain card shows **Verified** / **Missing** with its version, binary paths,
the real probe commands that were executed and the probe output. **Re-check toolchains** re-runs the
detection container and every real compile/run probe; while it runs the old report is hidden.

Policy: all compilers and runtimes are detected, version-checked and verified by compiling and running a
probe program inside the `uncode-worker` image. Compilers installed on this computer are never used, and
UNCODE never installs or changes software automatically. If a tool is missing, the card shows the
requirements and the rebuild command (`docker build -t uncode-worker runner`).

### Editor shortcuts and settings

`Ctrl+S` save all · `Ctrl+Enter` run · `Ctrl+F` find · `Ctrl+H` find and replace · `Ctrl+G` go to line ·
`F12` go to definition · `Shift+F12` find references · `F2` rename symbol · `Ctrl+.` quick fix ·
`Shift+Alt+F` format document · `Ctrl+Shift+O` outline · `F8` / `Shift+F8` next / previous problem.
Settings (font size, tab size, minimap, word wrap, auto save, folding, bracket matching, auto indent,
editor theme, layout) are stored in the browser (`localStorage`), per project.

## Languages

| Language | Compile | Run | Debug |
| --- | --- | --- | --- |
| C (GCC 15.2, Clang 21 available) | `gcc -Wall … -lm` (debug sessions build with `gcc -g -O0`) | yes | GDB: conditional / temporary breakpoints, watchpoints, stepping, locals, globals, arrays, pointers, structs, expressions, signals, pause |
| C++ (G++ 15.2, Clang++ 21 available) | `g++ -Wall -std=c++17` (debug sessions add `-g -O0`) | yes | GDB: conditional / temporary breakpoints, watchpoints, stepping, STL pretty-printing, classes, inheritance, templates, expressions, signals, pause |
| Python 3 (3.14) | syntax check only | yes | bdb: conditional / temporary breakpoints, stepping, locals, globals, nested containers, expressions, exceptions, pause |
| Java (OpenJDK 21, OpenJDK 25 available) | `javac -J-Xmx256m -d .` (debug sessions add `-g`) | yes | JDI: conditional / temporary breakpoints, stepping, locals, `this`, static / instance fields, boxed values, arrays, objects, threads, safe watch subset, exceptions, pause |
| JavaScript (Node 22) | `node --check` | yes | Node.js Inspector Protocol: conditional / temporary breakpoints, stepping, pause, locals / closure / global scopes, objects, arrays, watches, async stack frames, uncaught / all exceptions |

## Security model

Every container the runner starts uses `--rm --pull=never --network=none --read-only --cap-drop=ALL
--security-opt=no-new-privileges --user=65534:65534 --memory=512m --memory-swap=512m --cpus=1
--ulimit fsize=10000000 --tmpfs /tmp:size=64m,exec` (LSP containers use 768 MB / 1 GB for Java and more
processes). Per role:

- **compile**: workspace mounted read-write, 64 processes, 20 s timeout, 1 MB output cap.
- **run**: workspace mounted read-only, 64 processes, hard timeout `timeout -s KILL` + 2 s, 1 MB output
  cap; 24 queued / 4 concurrent jobs.
- **debug**: workspace read-only, 64 processes (128 for Java), 2 MB output cap, idle and session timeouts,
  at most 3 concurrent sessions; the debugger is driven over the container's own stdio — no debugger port
  is ever published.
- **program console**: workspace read-only, 64 processes, 4 sessions, 1 MB output and input caps.
- **project shell**: workspace is a private writable copy, the PTY broker script is mounted read-only,
  64 processes, 1 MB output and input caps, 4 sessions, labelled and swept on runner start.
- **language server**: separate container per session, 768 MB (1 GB Java), 128 processes (256 Java), 50 MB
  output cap, 2 sessions, 30 minute maximum lifetime.

Other controls:

- CPU quota: `--cpus=1` was verified under stress — 8 busy processes on the enforced container run at a
  cpu/wall ratio of ~0.98 (8.15 s wall for 8 CPU-seconds), while an identical uncapped control container
  finishes the same work at ratio ~3.78 (2.12 s). See [V3_6_SECURITY_AUDIT.md](V3_6_SECURITY_AUDIT.md).
- Project file paths are validated on both the web side and the runner: no absolute paths, no `..`, no
  control characters, workspace confined to the project directory; 20-file / 300 KB project limit.
- Docker commands are always invoked with argument arrays (never a shell string); user code is never
  placed on a host command line.
- Runner and web server listen on `127.0.0.1` only; the browser never receives Docker control or debugger
  ports.
- Orphaned `uncode` containers from a previous runner process and stale temp directories are removed on
  runner start; every container is removed when its job or session ends.
- Optional local account: scrypt-hashed passwords with per-user salt, hashed session tokens, login rate
  limiting (5 failures / 5 minutes).

Keep UNCODE local and single-user. Do not expose port 4000 or 3000 to a network. UNCODE is **not** ready
for public multi-user hosting until the security review items in the audit are completed.

## Google (Gmail) sign-in

The Workspace page has a **Sign in with Google** button that runs the OAuth 2.0 authorization-code flow
against Google. Configure the runner with:

| Variable | Meaning |
| --- | --- |
| `GOOGLE_CLIENT_ID` | OAuth 2.0 client ID from Google Cloud Console |
| `GOOGLE_CLIENT_SECRET` | OAuth 2.0 client secret |
| `UNCODE_PUBLIC_URL` | Public base URL of the web app, e.g. `https://uncode.example.com` (default `http://127.0.0.1:3000`) |
| `UNCODE_REQUIRE_AUTH` | `1` to require a signed-in account on every runner endpoint except `/health` and the sign-in routes |

In Google Cloud Console create a "Web application" OAuth client and add the authorized redirect URI
`<UNCODE_PUBLIC_URL>/api/account/google/callback`. The runner exchanges the authorization code itself,
reads the profile from Google's userinfo endpoint and accepts only accounts with a verified email.
A Google sign-in creates (or reuses) a local account without a password; password login for such an
account is rejected. The session token is returned to the web app in the URL fragment
(`/workspace#token=…`), stored in `localStorage` and removed from the address bar immediately. The
OAuth `state` parameter is single-use and expires after 10 minutes.

Google sign-in stays inactive until `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set; the button
then reports "Google login is not configured" instead of pretending to work. The flow was tested
against a local stub of Google's authorization, token and userinfo endpoints (`runner/google.test.ts`,
`runner/auth.test.ts` and a browser check of the token-fragment sign-in). A real Google account sign-in
has not been verified here because no Google OAuth client credentials are included in this repository.

## Deployment

The runner needs a real Docker daemon on the same host, so serverless platforms (Vercel, Netlify,
Cloudflare Workers, Render, Railway) cannot run the full application — at most the static UI can be
served there. A complete deployment is one Docker-capable Linux host (for example a VPS):

1. Install Node.js 24 and Docker, then clone the repository.
2. Build the worker image: `cd runner && npm run image`.
3. Build the web app: `cd web && npm ci && npm run build`.
4. Start the runner with `UNCODE_REQUIRE_AUTH=1`, `UNCODE_PUBLIC_URL=https://<your-domain>`,
   `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. It listens on `127.0.0.1:4000` only and must stay
   private; never publish port 4000 or mount the Docker socket into the web server.
5. Serve the web app with `npx next start -H 0.0.0.0 -p 3000` (or bind to `127.0.0.1` behind a TLS
   reverse proxy) and put HTTPS in front of it. The web server proxies `/api/*` to the runner and sends
   the user's `Authorization` header through.

This repository was **not** deployed to a public host from the development machine: no hosting
credentials were available, and the audit below still recommends completing the security review items
before exposing the app to untrusted users. Do not open port 4000 to a network.

## Manual commands

    cd runner && npm run image      # docker build -t uncode-worker runner
    cd runner && npm test           # real Docker test suite (needs ~8 GB RAM for Docker)
    cd runner && npm start          # runner on http://127.0.0.1:4000
    cd web && npm install && npm run build && npm start   # web on http://127.0.0.1:3000

See [V3_6_COMPLETION_REPORT.md](V3_6_COMPLETION_REPORT.md) for the V3.6 verification results, test
counts, benchmarks and known issues, [V3_6_SECURITY_AUDIT.md](V3_6_SECURITY_AUDIT.md) for the security
audit and [V3_6_BASELINE_AUDIT.md](V3_6_BASELINE_AUDIT.md) for the starting point of this release.
[V3_5_COMPLETION_REPORT.md](V3_5_COMPLETION_REPORT.md) is kept unchanged for history.
