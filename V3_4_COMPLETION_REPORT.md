# UNCODE V3.4 — Completion Report

- **Date:** 2026-12-27
- **Host:** Windows 11 (build 10.0.26300.10251), Git Bash, PowerShell 5.1
- **Scope:** V3.4 — real Windows installation, Docker verification, debugger repair and end-to-end validation of the existing V3.3 codebase (`uncode/`).
- **Verdict:** V3.4 is locally functional and verified on this machine. Every program and every debug session is compiled, executed and debugged inside the real `uncode-worker` Docker image; nothing runs on the host. Automated suite: **97 tests, 97 passed, 0 failed, 0 skipped**. Browser end-to-end runs were done in real Google Chrome against the production build.

### Status labels used in this report

| Label | Meaning |
| --- | --- |
| `IMPLEMENTED` | Code exists and is wired up, but was not exercised by this validation. |
| `INSTALLED` | Present in the host environment or in the worker image and confirmed there. |
| `CONFIGURED` | Setting/flag is written in code or config; not separately proven by its own runtime test. |
| `INTEGRATED` | Components are connected (web → runner → Docker) and exercised together. |
| `TESTED` | Actually executed during this validation and observed; a limitation or caveat is noted. |
| `VERIFIED` | Executed and the exact required workflow/outcome was observed end to end. |
| `FAILED` | Executed and did not meet the required outcome. |
| `NOT IMPLEMENTED` | No implementation exists (the UI says so where relevant). |
| `BLOCKED` | Could not be executed in this environment for an environmental reason (explained). |

`VERIFIED` is used only where the actual workflow was run and its output observed.

---

## 1. Summary of evidence

| Item | Result | Status |
| --- | --- | --- |
| Host Node.js, npm, Docker Desktop, Chrome | Pre-existing, versions confirmed; **nothing was installed on the host OS**, no admin rights, no PATH or system-setting changes | `VERIFIED` |
| `uncode-worker:latest` image | Built with `eclipse-temurin:21-jdk` + gcc, g++, gdb, python3, nodejs; 1.41 GB; tool versions printed from inside the container | `INSTALLED`, `VERIFIED` |
| Automated suite (`cd runner && npm test`, real Docker) | 97 tests / 97 pass / 0 fail / 0 skipped / 218.7 s | `VERIFIED` |
| Docker execution: C, C++, Python, Java, JavaScript | Run/compile/syntax error/runtime error/timeout/output limit/exit codes, 36-case matrix + browser E2E | `VERIFIED` |
| C debugger (GDB) | Breakpoints, step into/over/out, locals/globals/watches, pause, continue, stop, stdin, SIGSEGV — in tests and in browser E2E | `VERIFIED` |
| Python debugger (bdb) | Breakpoint, step into/over/out, locals/globals/containers/watches, uncaught exception pause, pause/continue/stop, 3-session limit — tests and browser E2E | `VERIFIED` |
| Java debugger (JDI) | Breakpoint, step into/over/out, locals/`this`/statics/arrays, watches, exception, stop — tests and browser E2E. **Pause is not supported** (disabled button + on-page notice) | `VERIFIED` (Pause: `NOT IMPLEMENTED`, surfaced in UI) |
| Frontend production build (Next.js 16.5.3, Turbopack) | Compiled, TypeScript clean, 5 routes prerendered | `VERIFIED` |
| Browser E2E (Chrome 159, production server) | Editor (5 languages + upload + stop), Workspace (templates, tests, export/import, account, history, reopen), Debugger (C/Python/Java), Compilers, mobile 390×844 | `VERIFIED` |
| Sandbox security controls | Network none, non-root, read-only FS, no capabilities, memory/CPU/pids/file-size/tmpfs limits, timeouts, output limit, temp cleanup, concurrency caps, loopback-only binding | `VERIFIED` (CPU limit: flag enforced only → `CONFIGURED`) |
| `setup.ps1` / `start.ps1` | Executed end to end on this Windows host | `VERIFIED` |
| `start.sh` | Executed in Git Bash; both services started and health-checked | `VERIFIED` |
| `setup.sh` | Executed end to end in Git Bash on this host | `VERIFIED` |
| In-app Qoder browser for interactive testing | The in-app Browser exposed no visible viewport in this session; headless Chrome with real Input events was used instead | `BLOCKED` (in-app only) |

---

## 2. Host environment (verified versions)

| Component | Version / detail | Status |
| --- | --- | --- |
| Windows | Windows_NT 10.0.26300.10251 (Windows 11) | `VERIFIED` |
| PowerShell | 5.1.26100.10248 | `VERIFIED` |
| Node.js | v24.20.0 (requirement: ≥ 22.18) | `INSTALLED` (pre-existing), `VERIFIED` |
| npm | 11.19.0 | `INSTALLED` (pre-existing), `VERIFIED` |
| Docker | Docker Desktop 29.9.2 (build a82e528), Docker Compose v5.6.1, WSL2 backend available | `INSTALLED` (pre-existing), `VERIFIED` |
| Google Chrome | 159.0.8154.113 (used as the E2E browser via DevTools protocol) | `INSTALLED` (pre-existing), `VERIFIED` |
| Host gcc / g++ / gdb / javac / java | Not installed on the host — and not needed; all compiling, running and debugging happens in the worker image | `NOT IMPLEMENTED` on host by design |
| Host Python | 3.12.10 as `python` only (`python3` is the Windows Store stub) — not used by UNCODE | `VERIFIED` |

**Installations performed in this session:** none on the host OS. The only install command was `npm install` inside `uncode/web` (dependencies already up to date). No administrator privileges were requested or used; PATH and system settings were not modified. Docker Desktop, Node.js and Chrome were already present before this session.

---

## 3. Installed dependencies

| Dependency | Where | Status |
| --- | --- | --- |
| Node.js 24.20.0, npm 11.19.0, Docker Desktop 29.9.2 | Host (pre-existing) | `INSTALLED`, `VERIFIED` |
| Web packages: `next` 16.5.3, `react` / `react-dom` 19.2.3, `monaco-editor` 0.53.x, `@monaco-editor/react` 4.7.x, `tailwindcss` 4.x, `typescript` 5.x | `uncode/web/node_modules` (npm) | `INSTALLED`, `VERIFIED` (production build uses them) |
| Runner packages | none — Node built-ins only (`node:http`, `node:sqlite`, `node:test`, `node:child_process`) | `IMPLEMENTED` |
| **Inside `uncode-worker`:** GCC | gcc (Ubuntu 15.2.0-16ubuntu1) 15.2.0 | `INSTALLED`, `VERIFIED` |
| inside image: G++ | g++ 15.2.0 | `INSTALLED`, `VERIFIED` |
| inside image: GDB | GNU gdb (Ubuntu 17.1-2ubuntu1) 17.1 | `INSTALLED`, `VERIFIED` |
| inside image: Python 3 | Python 3.14.4 (stdlib `bdb` debugger) | `INSTALLED`, `VERIFIED` |
| inside image: OpenJDK | javac 21.0.13.1, openjdk 21.0.13.1 2026-11-17 LTS; JDI driver `JavaDbg` compiled into `/opt/dbg` | `INSTALLED`, `VERIFIED` |
| inside image: Node.js | v22.22.1 | `INSTALLED`, `VERIFIED` |

The seven versions above were printed by running the tools inside the container (`docker run --rm uncode-worker sh -c '…'`), both by the setup scripts and by the Compilers page.

---

## 4. Worker image build

- **Dockerfile:** `uncode/runner/Dockerfile` — `FROM eclipse-temurin:21-jdk`, compiles `JavaDbg.java` (JDI driver) into `/opt/dbg`, installs `gcc libc6-dev g++ gdb python3 nodejs` via apt.
- **Build command:** `docker build -t uncode-worker runner` (run by `setup.ps1` and `setup.sh`).
- **Result:** exit code 0.
  - Image: `uncode-worker:latest`
  - Image ID: `20285838bb16`
  - Digest: `sha256:20285838bb16f38d14147384bd5c34b3db67d66ba2e1cb446b0420a96ce6ac60`
  - Size: 1.41 GB (1,413,373,820 bytes)
- **Tool check inside the image:** all seven tools responded (see section 3). Status: `VERIFIED`.
- **Old images left untouched:** `uncode-worker:local` (b2c61f897719, 1.02 GB, from the earlier V3.3 work) and `uncode-lang-*` / `uncode-runner:local` (3 days old, from earlier versions) still exist. They are not used by V3.4 and were not deleted; remove them manually if no longer needed.

---

## 5. Automated test suite (real Docker worker)

Command: `cd uncode/runner && npm test` → `node --test --test-concurrency=1`. Also run by `setup.ps1` and `setup.sh`.
Result from the final source state: **tests 97, pass 97, fail 0, cancelled 0, skipped 0, duration 218,685 ms** (≈ 3 min 39 s). Log: `/tmp/uncode-setup3.log` (Git Bash path) on this machine.

| Test file | Tests | Covers | Status |
| --- | --- | --- | --- |
| `runner.test.ts` | 54 | 36-case execution matrix, exit codes, compile-only, multi-file C, syntax at compile stage, concurrency, missing image/binary, tool versions, request validation | `VERIFIED` |
| `debug.test.ts` | 18 | GDB, bdb, JDI sessions against real containers, session isolation, limits, pause/stop | `VERIFIED` |
| `sandbox.test.ts` | 12 | Docker sandbox controls measured from inside the containers | `VERIFIED` |
| `server.test.ts` | 7 | HTTP API: health, validation, run/stop, compile, concurrency cap/queue, accounts/projects/history, debug endpoints, compilers checks | `VERIFIED` |
| `store.test.ts` | 6 | SQLite store: privacy, auth, history, input rejection, compare, validation | `VERIFIED` |

### 5.1 Execution matrix — every case real Docker (`runner.test.ts` #0–#35)

For each language: Hello World (success), arithmetic + function + loop + stdin (success), compile/syntax error (`compile_error` at `compile` stage), runtime exception (`runtime_error`), non-zero exit / abort (`runtime_error`), infinite loop (`timeout`, killed at ≈ 11 s), unbounded output (`output_limit`, killed after the 1 MB cap).

| Language | Successful cases | Compile error | Runtime errors | Timeout | Output limit | Exit code passthrough |
| --- | --- | --- | --- | --- | --- | --- |
| C | #0 Hello World, #1 sum of squares from stdin (`3` → `14`), #7 stdin ×2 + stderr | #2 | #3 `return 3`, #6 null-pointer dereference | #4 (11.1 s) | #5 | exit code 3 passed through |
| C++ | #8 Hello World, #9 sum from stdin + stderr | #10 | #11 uncaught `std::runtime_error("boom")`, #12 `return 4` | #13 (11.4 s) | #14 | exit code 4 passed through |
| Python | #15 Hello World, #16 sum from stdin | #17 SyntaxError | #18 `1/0` ZeroDivisionError, #19 `sys.exit(5)` | #20 (11.0 s) | #21 | exit code 5 passed through |
| Java | #22 Hello World, #23 sum from stdin | #24 | #25 `RuntimeException("boom")`, #26 `System.exit(6)` | #27 (11.7 s) | #28 | exit code 6 passed through |
| JavaScript | #29 Hello World, #30 sum from stdin + stderr | #31 SyntaxError | #32 `throw new Error("boom")`, #33 `process.exit(7)` | #34 (11.0 s) | #35 | exit code 7 passed through |

Note on exit codes: any non-zero exit is classified `runtime_error` **and** the real exit code is returned to the UI (`exitCode` 3/4/5/6/7 were each asserted).

### 5.2 Other runner tests (all `VERIFIED`)

- Compile only: succeeds without running (`stdout` empty); surfaces compiler warnings; reports errors for C, Python, Java, JavaScript at `compile` stage.
- Multi-file C project (`main.c` + `util.c`) compiles and runs → `42`.
- Python syntax error is reported at the compile stage with `SyntaxError` and no debugger-driver noise in the message.
- Five concurrent runs stay separate and return their own output.
- Missing worker image → `system_error` mentioning docker; missing binary → `system_error`; tool versions are read from the worker image.
- Request validation rejects malformed requests (`validate`).

---

## 6. Docker execution results — browser E2E (Editor page)

Browser: Google Chrome 159 headless (window 1280×900), production build served by `next start` on `http://127.0.0.1:3000`, runner on `http://127.0.0.1:4000`. Code was typed into Monaco through real input events (mouse click, Ctrl+A, Backspace, paste event); buttons were clicked with real mouse events. Evidence: `e2e-editor-c.json`, `e2e-editor-other.json`, screenshots `01`–`06` (paths in section 14). Console errors: **0**; external network resources loaded by the editor page: **0**.

### 6.1 C (`main.c`) — final production build

| Action | Observed result | Status |
| --- | --- | --- |
| Select language C, type program (add function, `scanf("%d %d")`, `printf` to stdout, `fprintf` to stderr), stdin `7 8` → **Run** | `SUCCESS · run stage · exit code 0 · 679 ms` — `STANDARD OUTPUT: sum=15`, `WARNINGS: done` | `VERIFIED` |
| **Compile** | `SUCCESS · compile stage · exit code 0 · 846 ms` — "Compiled successfully with no errors." | `VERIFIED` |
| Compile error (`int x = ;`) → **Compile** | `COMPILE ERROR · compile stage · exit code 1` — `main.c:3:13: error: expected expression before ';' token` | `VERIFIED` |
| Runtime error (`return 3;` after a `printf`) → **Run** | `RUNTIME ERROR · run stage · exit code 3 · 545 ms` — stdout `1` preserved | `VERIFIED` |
| Infinite loop → **Run**, then **Stop** | While running: button shows "Running…", Stop enabled, panel shows "Running in the Docker worker…". Click Stop → `STOPPED · run stage · exit code 137` — "Program stopped (exit code 137) with no output." | `VERIFIED` |
| Editor content persisted | `localStorage.uncode['main.c']` equals the typed program exactly | `VERIFIED` |

### 6.2 Python, Java, C++, JavaScript, upload (production build with bundled Monaco)

| Language | Run (stdin → stdout) | Compile | Compile error | Runtime error | Stop |
| --- | --- | --- | --- | --- | --- |
| Python (`main.py`) | `sum=10`, warnings `done` (stdin `1 2 3 4`) | success | `SyntaxError: invalid syntax` | `ZeroDivisionError` exit 1, stdout `before` kept | `STOPPED` exit 137 |
| Java (`Main.java`) | `sum=15`, warnings `done` (stdin `7 8`) | success | `Main.java:3: error: illegal start of expression` | `ArrayIndexOutOfBoundsException` at `Main.java:5`, exit 1 | `STOPPED` exit 137 |
| C++ (`main.cpp`) | `sum=7` (stdin `3 4`) | — | `error: expected primary-expression before ';' token` | — | — |
| JavaScript (`main.js`) | `sum=18` (stdin `5 6 7`) | — | `SyntaxError: Function statements require a function name` | `TypeError: Cannot read properties of null (reading 'x')` exit 1 | — |

- **Upload:** choosing `uploaded_hello.cpp` through the real `<input type="file">` added `uploaded_hello.cpp` to the project files; **Run** → `SUCCESS · run stage · exit code 0 · 1231 ms`, stdout `uploaded cpp ok`. Status: `VERIFIED`.
- **Persistence:** `localStorage.uncode` for `main.py`, `Main.java`, etc. matches what was typed. Status: `VERIFIED`.
- **Compile vs runtime classification:** a syntax/type error is always `COMPILE ERROR` at the `compile` stage; a program that builds but exits non-zero is `RUNTIME ERROR` at the `run` stage with the exit code shown; infinite loop is `TIMED OUT`; runaway output is `OUTPUT LIMIT`; user Stop is `STOPPED`. Status: `VERIFIED` (browser E2E for compile/runtime/stop; timeout and output limit `VERIFIED` in the automated real-Docker matrix, section 5.1).
- **No execution on the host:** every run/compile goes through `POST /run` / `POST /compile` → `docker run … uncode-worker`; the runner never invokes a host compiler or interpreter (see `runner/runner.ts`). Status: `VERIFIED` (code inspection + sandbox tests in section 9).

---

## 7. Debugger results

Each debugger was verified twice: in `debug.test.ts` against real containers and manually in Chrome against the production build (`e2e-debug.json`, screenshots `10`–`13`). The debug page adds breakpoints only by clicking the Monaco gutter, shows "Stopped (reason) at file:line in fn()", stdout, "Program exited with code N", "Session closed", and a side panel with Variables, Call stack, Watches and Breakpoints.

### 7.1 C — GDB 17.1 (`gdbdrv.py` inside `uncode-worker`)

| Action | Observed | Status |
| --- | --- | --- |
| Set breakpoint on main.c:11 via gutter click (toggle on → off → on verified) | `Paused: breakpoint`, `main() · main.c:11`; variables `x = 3`, `y = 4`, `r` uninitialized | `VERIFIED` |
| Watches | `x = 3`; `a + b = No symbol "a" in current context.` (correctly reports the variable does not exist in `main`) | `VERIFIED` |
| Step into | `add() · main.c:4`, `a = 3`, `b = 4`, watch `a + b = 7` | `VERIFIED` |
| Step over | `main.c:5`, `sum = 7` | `VERIFIED` |
| Step out | returns to `main() · main.c:11` (the call site; one more step over completes the assignment — GDB `finish` semantics) | `VERIFIED` |
| Step over | `main.c:12`, `r = 7` | `VERIFIED` |
| Continue | console shows stdout `r=7`, "Program exited with code 0", "Session closed"; status back to "Not debugging" | `VERIFIED` |
| Pause on a busy loop | Pause button enabled with title "Interrupt the running program"; click → `Paused: paused` at `main.c:5 in main()`; **Stop** → "Session closed" | `VERIFIED` |
| Automated tests | breakpoint, recursion, watch, step out, exit; two sessions stay separate; step into/over/out with locals, globals, arrays, pointers and watches; stdin while debugging; SIGSEGV stops with exit 139; pause → continue hits breakpoint → stop cleans up | `VERIFIED` |

### 7.2 Python — bdb (`pydbg.py` inside `uncode-worker`, Python 3.14.4)

| Action | Observed | Status |
| --- | --- | --- |
| Breakpoint on main.py:10 via gutter | `Paused: breakpoint`, `main() · main.py:10`; frames `<module>() main.py:13` → `main() main.py:10`; `x = 3`, `y = 4` | `VERIFIED` |
| Watches | `x + y = 7`; `a + b = NameError: name 'a' is not defined` | `VERIFIED` |
| Step into | `add() · main.py:4`, `a = 3`, `b = 4`; `a + b = 7`, `x + y = NameError` | `VERIFIED` |
| Step over | `main.py:5`, `s = 7` | `VERIFIED` |
| Step out | `main() · main.py:11`, `r = 7` (lands on the statement after the call, result already assigned — stdlib bdb semantics) | `VERIFIED` |
| Continue | "Program exited with code 0", "Session closed" | `VERIFIED` |
| Pause | stdout `started` appears, Pause → `Paused: paused` at `main.py:3 in <module>`; **Stop** → "Session closed" | `VERIFIED` |
| Uncaught exception (`x = 1 / 0`) | `Paused: exception: ZeroDivisionError: division by zero` at `main.py:2 in <module>`; Continue → "Program exited with code 1", "Session closed" | `VERIFIED` |
| Automated tests | breakpoint, recursion, watch, step out, exit; two separate sessions; step into/over/out with locals/globals/containers/watches; exception pauses with clean traceback; pause → continue hits breakpoint; SystemExit code and stdin; **three-session limit**, stop closes the session and removes the container | `VERIFIED` |

### 7.3 Java — JDI (`JavaDbg.java` inside `uncode-worker`, OpenJDK 21.0.13.1)

| Action | Observed | Status |
| --- | --- | --- |
| Breakpoint on Main.java:10 via gutter | `Paused: breakpoint`, `main() · Main.java:10`; `args` (`String[]`) `length 0`; `grid` (`int[][]`) `length 2`; `x = 3`, `y = 4` | `VERIFIED` |
| Watches | `x = 3`; `grid[1] = length 2`; `x + y = Cannot evaluate: Unknown name` (expressions are not supported; the limitation is shown) | `VERIFIED` |
| Pause control | Disabled while debugging, with title and on-page notice "Pause is not supported by the Java debugger (JDI)" | `NOT IMPLEMENTED` (surfaced in UI) |
| Step into | `add() · Main.java:3`, `a = 3`, `b = 4` | `VERIFIED` |
| Step over | `Main.java:4`, `sum = 7` | `VERIFIED` |
| Step out | `main() · Main.java:10` (call site) | `VERIFIED` |
| Step over | `Main.java:11`, `r = 7` | `VERIFIED` |
| Continue | stdout `r=7`, "Program exited with code 0", "Session closed" | `VERIFIED` |
| Long-running program with Pause disabled | Status "Running", Pause stays disabled, notice visible; **Stop** → "Session closed" | `VERIFIED` |
| Automated tests | breakpoint, recursion, watch, step out, exit; two sessions stay separate; exception, locals and array watch; step into and step over; statics, `this`, arrays and unsupported watch expressions | `VERIFIED` |

### 7.4 Debugger limits and cleanup

- Max 3 active debug sessions (`exited` sessions no longer count against the cap; verified by the three-session test; the browser E2E ran successive C, Python and Java sessions without hitting a stale-session block).
- Debug container flags (see section 9) verified for Python and Java by `sandbox.test.ts`; the C driver uses the same shared launcher (`debug.ts`), status `CONFIGURED` for the C-specific flag test.
- Watches: max 10, each evaluated string limited to 200 chars, control characters rejected (Java watches trimmed of newlines) — `CONFIGURED`.
- Idle sessions stop after 60 s and are forgotten after 60 s — `CONFIGURED` (the debug tests verify stop/cleanup paths, not the idle timer with real time).
- After the debugger E2E: `docker ps -a --filter name=uncode` returned no containers (no leftovers). Status: `VERIFIED`.
- Output stream cap during debugging: 2,000,000 bytes → session stopped (`CONFIGURED`; not separately load-tested).

---

## 8. Frontend production build and browser E2E

### 8.1 Production build

- `cd uncode/web && npm run build` → Next.js 16.5.3 (Turbopack): "Creating an optimized production build … ✓ Compiled successfully in 8.2s; Running TypeScript … Finished TypeScript in 6.7s … ✓ Generating static pages (6/6); Finalizing page optimization".
- Routes: `/` (editor), `/_not-found`, `/compilers`, `/debug`, `/workspace` — all prerendered static content. Status: `VERIFIED`.
- Repairs made in V3.4 that the build reflects:
  - Monaco is now bundled as ESM into the app with its language workers emitted as `/_next/static/chunks/turbopack-worker-*.js` and loaded via `new Worker(new URL('monaco-editor/esm/vs/…', import.meta.url), { type: 'module' })` for json / css / html / typescript / editor labels. The previous AMD loader + copied `/public/monaco` static files and `scripts/sync-monaco.mjs` were removed; nothing is fetched from a CDN. Verified: 0 external resources, 0 console errors, no more "Missing requestHandler or method: getCodeFixesAtPosition / getSyntacticDiagnostics / provideInlayHints / getNavigationTree / getDocumentHighlights" worker exceptions during JavaScript editing.
  - Mobile editor collapse fixed: the editor wrapper is now `h-[50vh] shrink-0 md:h-auto md:min-h-0 md:flex-1 md:shrink`, so `.monaco-editor` is 422 px tall at 390×844 instead of 5 px.
  - `web/.gitignore` trimmed to `node_modules/`, `.next/`, `*.tsbuildinfo`.

### 8.2 Test harness

- The Qoder in-app browser could not be used for interaction in this session (no visible viewport: pointer actions and screenshots unavailable) → `BLOCKED` for in-app only.
- Instead, Google Chrome 159 was launched headless with remote debugging on `127.0.0.1:9333` and driven through the DevTools protocol (`Input.dispatchMouseEvent` / `Input.dispatchKeyEvent` for real clicks and keys, `Runtime.evaluate` for assertions, `Page.captureScreenshot`). The harness and result files are scratch files outside the repository (section 14). Dialogs (`confirm`, `alert`) were accepted and recorded.
- Limitation of the harness: the real OS clipboard was not used; text was inserted into Monaco with a synthetic paste `ClipboardEvent` after clicking the editor and pressing Ctrl+A / Backspace. Saving, compiling, running, debugging and uploading all used real user-path controls.

### 8.3 Editor page (`/`)

Already detailed in section 6. Additional checks: language selector lists C, C++, Python, Java, JavaScript; switching language reuses an existing file with that extension or creates `main.c` / `main.cpp` / `main.py` / `Main.java` / `main.js`; "Add" file validates names (`.c .h .cpp .hpp .py .java .js .txt`, max 20 files, 200 KB upload cap) and shows an alert banner on invalid names; "Download <file>" produces the file; "Debug in GDB / bdb / JDI" link points to `/debug` only for C, Python, Java. Every control on the page performs an action. Status: `VERIFIED`.

### 8.4 Workspace page (`/workspace`)

| Area | Observed | Status |
| --- | --- | --- |
| No account | Log in / Register form shown; "No saved projects yet." | `VERIFIED` |
| Create projects from templates (c-demo, python-demo, java-demo) | Confirm dialog accepted; navigated to editor; active files `main.c`, `main.py`, `Main.java`; each **Run** → `SUCCESS · exit code 0`, stdout `Hello World` | `VERIFIED` |
| Test cases | File `Main.java`, mode "Ignore trailing space", two cases (expected `saved v1` and `WRONG`); **Run tests** → counter "1 of 2 passed"; results `Passed\nsaved v1` and `Failed\nsaved v1` | `VERIFIED` |
| Export editor files | Real browser download of `project.json`; content matches the editor files | `VERIFIED` |
| Import | Choosing the exported `project.json` through the file input restored the editor files | `VERIFIED` |
| Register / auto-save | Account `testermy5xn6x2` → "Account \"testermy5xn6x2\" created. You are signed in."; project `java-saved` saved automatically; **Run** → `saved v1` | `VERIFIED` |
| Execution history | Entry "12/27/2026, 7:47:52 PM — Main.java (java) · success · 1559 ms"; **Reopen code** restored the earlier `saved v1` code after the editor had been changed to `saved v2` | `VERIFIED` |
| Rename / Save / Open / Delete | Renamed to `java-renamed`; Save → "Project saved."; editor cleared, **Open** restored `Main.java` with `saved v2`; Delete → "No saved projects yet." | `VERIFIED` |
| Log out / Log in | "Signed out."; Log in → "Signed in as \"testermy5xn6x2\"." with project visible | `VERIFIED` |
| Delete account | "Account deleted." and return to Log in form; the local SQLite store (`runner/uncode.db`, git-ignored) was empty afterwards (0 users/sessions/projects/history rows) | `VERIFIED` |

Console errors during workspace E2E: 0.

### 8.5 Debug page (`/debug`)

Detailed in section 7. UI controls verified: Start debugging / Restart debugging, Continue, Step over, Step into, Step out, Pause (enabled only while running for C/Python; disabled with explanation for Java and while paused), Stop; status in `span[role=status]` ("Not debugging" → "Starting…" → "Running" / "Paused: <reason>" → "Finished"/"Not debugging"); console `aria-label="Debugger console"`; state panel `aria-label="Debugger state"` with Variables / Call stack / Watches (input "Add watch expression" + Add; removable shows `name = value` or the error text) / Breakpoints (removable). For C++ and JavaScript files the page states that no debugger is available instead of offering Start. Status: `VERIFIED`.

### 8.6 Compilers page (`/compilers`)

- Auto-checks `/api/compilers` on load ("Checking…"), then summary: **"8 of 8 checks verified in worker image uncode-worker."** and "Last checked: 12/27/2026, 7:53:59 PM". Status: `VERIFIED`.
- Cards under Compilers: GCC (gcc 15.2.0), G++ (g++ 15.2.0), CPython (Python 3.14.4), OpenJDK (Java 21.0.13.1), Node.js (v22.22.1); under Debuggers: GDB ("GNU gdb (Ubuntu 17.1-2ubuntu1) 17.1", detail "Real debug session stopped at probe.c:3"), Python debugger (bdb, "Real debug session stopped at probe.py:2"), Java debugger (JDI (JavaDbg), "Real debug session stopped at Probe.java:3"). Every card shows badge VERIFIED, Installed: Yes, Verified by execution: Yes, Platform: "Linux worker container". Status: `VERIFIED`.
- **Re-check dependencies** button re-ran all checks ("Last checked" moved from 7:53:59 PM to 7:54:14 PM), still 8 of 8. Console errors: 0. Status: `VERIFIED`.
- Server side: `GET /compilers` actually compiles and runs a probe in every language, runs `gdb --version`, a C GDB probe session, a bdb session and a JDI session inside the worker image (`server.test.ts` "compilers endpoint performs real dependency checks", 12.1 s). Status: `VERIFIED`.

### 8.7 Responsive layout (390×844)

| Page | scrollWidth / innerWidth | Notes |
| --- | --- | --- |
| `/` | 375 / 390 | no horizontal overflow; Monaco height 422 px (was 5 px before the fix) |
| `/workspace` | 375 / 390 | no overflow |
| `/debug` | 375 / 390 | no overflow |
| `/compilers` | 375 / 390 | no overflow |

Console errors: 0. Screenshots `mobile-editor.png`, `mobile-workspace.png`, `mobile-debug.png`, `mobile-compilers.png`. Status: `VERIFIED`.

### 8.8 UI quality (no decorative controls)

Every visible control was exercised in the E2E runs (Editor: Run, Compile, Stop, Upload files, Download <file>, language select, file add/remove, stdin, Debug link; Workspace: Create project, Add case, Run tests, Export, Import, Register/Log in/Log out/Delete account, Open/Save/Rename/Delete, Reopen code; Debug: all buttons listed in 8.5, watches, breakpoints; Compilers: Re-check dependencies; header navigation). Controls that are intentionally unavailable are `disabled` and explain why (Stop with no job, Pause for Java, Start when the file's language has no debugger). Known limitations are shown as text on the relevant pages (C++/JavaScript debugger unavailable; Java Pause; Java watch expressions; Java array watch values). No telemetry, no external assets, no AI or network calls. Status: `VERIFIED`.

---

## 9. Security verification

Every control below lives in `uncode/runner` (server side). The browser only calls the local JSON API on `127.0.0.1:3000` (`/api/*` is rewritten to `127.0.0.1:4000`); it never receives Docker access or a debugger port.

| Control | Implementation | Verified by | Status |
| --- | --- | --- | --- |
| Network isolation | `--network=none` on every run and debug container | `sandbox.test.ts` "network access is disabled" (real connection attempt fails), "run container flags are enforced" | `VERIFIED` |
| Non-root user | `--user=65534:65534` | "sandbox runs as non-root with no capabilities and read-only kernel limits" | `VERIFIED` |
| Capabilities dropped | `--cap-drop=ALL --security-opt=no-new-privileges` | same test as above (kernel capability/attribute checks inside the container) | `VERIFIED` |
| Read-only root filesystem | `--read-only` | "root filesystem is read-only while running", "compile stage can write build output into the workspace" | `VERIFIED` |
| Read-only workspace at run/debug time | `--mount type=bind,src=<job tmpdir>,dst=/w,readonly` (run stage) | "root filesystem and /w are read-only while running" | `VERIFIED` |
| Memory limit | `--memory=512m --memory-swap=512m` | "memory limit kills a runaway allocation" | `VERIFIED` |
| CPU limit | `--cpus=1` | Present in the `docker run` argument list asserted by "run container flags are enforced"; no CPU-starvation benchmark was run | `CONFIGURED` |
| Process limit | `--pids-limit=64` (execution, C/Python debug), `128` (Java debug) | "process limit blocks a thread bomb"; "debug container flags are enforced for Python/Java" | `VERIFIED` |
| File size / temp space | `--ulimit fsize=10000000`, `--tmpfs /tmp:size=64m,exec` | "file size and /tmp size limits are enforced" | `VERIFIED` |
| Hard timeouts | compile 20 s, run 10 s, debug 600 s, all via `timeout -s KILL`; idle debug sessions stop after 60 s | Matrix timeout cases (C, C++, Python, Java, JavaScript) finished in 11.0–11.7 s as `timeout`; debug timeout/idle are `CONFIGURED` | `VERIFIED` (execution), `CONFIGURED` (debug idle) |
| Output-size limit | 1 MB per run/compile stream, 2 MB per debug session; stream stopped when exceeded | Matrix `output_limit` cases for all five languages; debug cap `CONFIGURED` | `VERIFIED` (execution) |
| Per-job temp workspace | Fresh `mkdtemp('uncode-')` per job, removed in `finally` | "containers and temp directories are cleaned up after every outcome" (13.9 s, all outcome kinds), "separate runs cannot see each other's temporary files" | `VERIFIED` |
| Container cleanup | `--rm`, named container, `docker kill` on stop/timeout, leftover check | Cleanup test above; debug "stop closes session and removes container"; `docker ps -a --filter name=uncode` empty after debugger E2E | `VERIFIED` |
| Concurrency / queue limits | Runner: at most 24 jobs known, max 4 running, extra requests queued, overflow rejected; debug: max 3 active sessions | `server.test.ts` "concurrency is capped at 4 and the queue rejects overflow"; "debug endpoints"; `debug.test.ts` "three session limit, stop closes session and removes container" | `VERIFIED` |
| Debugger container limits | Same sandbox flag set as run containers (network none, read-only, non-root, caps dropped, 512m, 1 CPU, pids 64/128, fsize, tmpfs, workspace read-only) | "debug container flags are enforced for Python", "… for Java" (inspect the real container configuration) | `VERIFIED` (Python, Java); C uses the same launcher → `CONFIGURED` |
| No Docker socket / debugger ports exposed | Containers never receive `/var/run/docker.sock`; debuggers are stdio pipes in the runner process; browser talks only HTTP JSON to `/api/*` | Code inspection of `runner.ts`, `debug.ts`, `server.ts`; E2E page made no non-localhost requests | `VERIFIED` |
| Loopback binding | Runner listens on `127.0.0.1:4000`; web on `127.0.0.1:3000` (`next start -H 127.0.0.1`) | `netstat` after `start.ps1` and `start.sh`: both PIDs bound to `127.0.0.1` only | `VERIFIED` |
| API request hardening | JSON content-type only (else 404), 400 KB body cap (413), id `/^[\w-]{1,64}$/` and duplicate-id rejection, file-name regex, ≤ 20 files, ≤ 200 KB per file, language whitelist | `runner.test.ts` "validation rejects bad requests"; `server.test.ts` "health endpoint and request validation", "run, stop and duplicate ids"; `store.test.ts` "path traversal and option injection are rejected", "updates cannot store invalid files" | `VERIFIED` |
| Uploaded code never runs on the app server | All compile/run/debug commands are `docker run … uncode-worker`; runner has no host compiler invocation | Code inspection + all tests above being container-measured | `VERIFIED` |
| Accounts / stored data | Passwords hashed with scrypt; projects private to their owner; account deletion removes access and rows | `store.test.ts` "authentication", "projects persist and are private to their owner", "history is stored and account deletion ends access"; `server.test.ts` "accounts, projects and run history over HTTP"; E2E delete-account left an empty DB | `VERIFIED` |
| Local single-user posture | No public exposure; README states "Keep UNCODE local and single-user. Do not expose port 4000 or 3000 to a network." | Documentation + loopback binding | `VERIFIED` (documented) |

**Not covered by this validation (honest gaps):** no penetration test of the local HTTP API, no container image CVE scan, no CPU-starvation benchmark, no hostile multi-user/network-exposed deployment test (explicitly out of scope until security is verified). Do not expose the ports to a network.

---

## 10. Setup and start scripts

| Script | What was run | Result | Status |
| --- | --- | --- | --- |
| `setup.ps1` | Executed on this Windows host (PowerShell 5.1). Checks Node.js (≥ 22.18), Docker, WSL2; builds `uncode-worker`; prints tool versions inside the image; `npm install` for web; `npm run build`; runs `node --test --test-concurrency=1` | Exit code 0: build OK, 97/97 tests pass. No software was installed without permission (the winget path only prompts and was not needed) | `VERIFIED` |
| `start.ps1` | Executed: checks dependencies and build, starts runner on `127.0.0.1:4000` (health-checked) and web (`next start -H 127.0.0.1`) on `127.0.0.1:3000` | "OK Runner is healthy (http://127.0.0.1:4000). Local: http://127.0.0.1:3000 ✓ Ready in 478ms"; both bound to loopback only | `VERIFIED` |
| `start.sh` | Executed in Git Bash: same checks, reuses a healthy runner, starts web | Runner healthy, "✓ Ready in 844ms"; both bound to loopback only | `VERIFIED` |
| `setup.sh` | Executed end to end in Git Bash on this host | Exit code 0: image built, seven tools verified, `npm install`, production build, 97/97 tests pass (log `/tmp/uncode-setup-sh.log`) | `VERIFIED` |
| CI workflow | `.github/workflows/ci.yml` runs `sh setup.sh` on `ubuntu-latest` with Node 22 | Written in the repo; not executed here (no GitHub run was triggered) | `IMPLEMENTED` |

Note: after the E2E runs the servers were stopped; ports 3000 and 4000 are free.

---

## 11. V3.3 feature disposition → V3.4

| Feature | V3.3 state (from `V3_3_COMPLETION_REPORT.md`) | V3.4 status |
| --- | --- | --- |
| Docker worker image with toolchains | not built | `INSTALLED`, `VERIFIED` |
| C, C++, Python, Java, JavaScript compile/run | host stand-in only | `VERIFIED` in real Docker (tests + browser) |
| C debugger (GDB) | FAILED (GDB missing, 2 tests) | `VERIFIED` (tests + browser) |
| Python debugger (bdb) | host stand-in only | `VERIFIED` in real Docker (tests + browser) |
| Java debugger (JDI) | host stand-in only | `VERIFIED` in real Docker (tests + browser); Pause `NOT IMPLEMENTED` and surfaced |
| C++ / JavaScript debuggers | not implemented | `NOT IMPLEMENTED` (page states the limitation) |
| Process/memory/CPU/file/network isolation | configured, not tested | `VERIFIED` (`--cpus=1` flag `CONFIGURED`) |
| Concurrency, queue, debug session limits | implemented, not tested in Docker | `VERIFIED` |
| `setup.ps1`, `start.ps1`, `setup.sh`, `start.sh` | implemented, not run | `VERIFIED` (all four executed; `setup.sh` in Git Bash) |
| Frontend production build | not run | `VERIFIED` (Next.js 16.5.3 build, 5 routes) |
| Browser UI (editor, workspace, debug, compilers) | not tested | `VERIFIED` in Chrome 159 E2E |
| Monaco workers | broken AMD loader with copied static files | Repaired: bundled ESM + bundled module workers, 0 console errors, 0 external requests |
| Tests | 37 tests, 35 pass, 2 fail (host stand-ins) | 97 tests, 97 pass, 0 fail (real Docker) |

---

## 12. Remaining bugs and known limitations

No test failed in the final state. The following behaviors are known limitations or rough edges, not hidden:

1. **Java Pause is unavailable** — the JDI driver is synchronous (it pauses the JVM for each step and cannot asynchronously interrupt a free-running program). The Pause button is disabled with a title and an on-page notice. Use Stop instead, or set breakpoints before Continue.
2. **Java watches** accept names, `this`, field paths, array indexes and `.length` (`x`, `this.base`, `arr[1]`, `arr.length`), **not expressions** such as `x + y` — those show "Cannot evaluate: Unknown name". Array/object watch values are shown only as `length N` / their type; expand the variable in the Variables panel to see elements and fields. Watch values are refreshed only while paused.
3. **Step-out semantics** differ by debugger and are standard for the underlying engine: GDB `finish` (C) stops at the call site, so one more Step over completes the assignment; Python bdb Step out from inside a function lands on the next statement of the caller with the result already assigned; Java JDI Step out returns to the call site.
4. **C++ and JavaScript have no debugger.** The Debug page shows that clearly; only C (GDB), Python (bdb) and Java (JDI) can start sessions.
5. **Java source rules:** single public class named after the file (`Main.java`), no packages.
6. **Project files:** only text files with extensions `.c .h .cpp .hpp .py .java .js .txt`; up to 20 files per project; uploads limited to 200 KB per file; the browser text area is the storage (localStorage `uncode`), with accounts/projects/history in the runner's local SQLite database.
7. **C/C++ compile all `.c`/`.cpp` files in the project together; Java compiles all `.java` files** — a stray broken file (for example a leftover upload) causes a compile error for the whole project. This is by design for multi-file projects; remove unused files with the × button.
8. **Compile-stage timeouts** (20 s) and run-stage timeouts (10 s) are fixed; very large legitimate compiles (e.g. heavy C++ templates) could hit the compile timeout.
9. **Debug idle timeout:** 60 s without progress stops a paused session (`CONFIGURED`; not exercised with real elapsed time in the E2E).
10. **Leftovers outside the repository:** the E2E scripts, result JSON files and screenshots remain in `%TEMP%\uncode-e2e` (≈ 1.2 MB, safe to delete); the headless Chrome instance was stopped and its scratch profile `%TEMP%\uncode-e2e-chrome` removed; pre-existing Docker images from earlier versions (`uncode-worker:local`, `uncode-lang-*`, `uncode-runner:local`) are untouched; `runner/uncode.db` exists as an empty, git-ignored local database created during E2E.
11. **In-app Qoder browser** could not be used interactively in this session (`BLOCKED`: no visible viewport). All browser evidence comes from real Google Chrome 159 (headless) using real mouse/keyboard events; a quick manual look in a normal visible Chrome window is recommended but was not possible through the in-app browser here.
12. **CI workflow** has not been run on GitHub.

---

## 13. Unsupported features (displayed clearly in the UI)

| Feature | UI behavior |
| --- | --- |
| Debugging C++ and JavaScript | Debug page shows that these languages have no debugger; no Start button; editor shows no "Debug in…" link for them |
| Java Pause | Disabled button with explanation; notice on the page |
| Java watch expressions (e.g. `x + y`) | Shown as "Cannot evaluate: Unknown name"; Variables panel still shows values |
| Java array/object watch values | Shown as `length N` / type |
| Dashboard, folders, streaming terminal, deployment | Not present (unchanged from V3.3 audit; outside V3.4 scope) |
| AI / ML / LLM features | Not present anywhere; no API keys, no external services |

---

## 14. Reproducing and evidence

**Re-run everything:**

```powershell
# Windows PowerShell
cd C:\Users\VARUN REDDY\Documents\Qoder\2026-12-27\fea79d28\uncode
powershell -ExecutionPolicy Bypass -File setup.ps1     # image, build, 97 real-Docker tests
powershell -ExecutionPolicy Bypass -File start.ps1     # runner 127.0.0.1:4000 + web 127.0.0.1:3000
```

```sh
# Linux / macOS / Git Bash
sh setup.sh
sh start.sh
```

Manual pieces: `cd runner && npm test` (real Docker, ≈ 3.5 min), `cd runner && npm run image`, `cd web && npm install && npm run build && npm start`.

**Evidence files from this validation** (scratch files outside the repository; safe to delete):

- Logs: `/tmp/uncode-setup3.log` (final `setup.ps1`, EXIT=0), `/tmp/uncode-setup-sh.log` (`setup.sh`, EXIT=0), `/tmp/uncode-start.log` (`start.ps1`), `/tmp/uncode-start-sh.log` (`start.sh`) — Git Bash `/tmp` = `C:\Users\VARUN REDDY\AppData\Local\Temp`.
- Browser E2E results (`%TEMP%\uncode-e2e\`): `e2e-editor-c.json`, `e2e-editor-other.json`, `e2e-workspace.out` / `e2e-workspace2.mjs`, `e2e-debug.json`, `e2e-compilers.json`, `e2e-responsive.json`, harness `cdp.mjs`, scripts `e2e-*.mjs`.
- Screenshots (`%TEMP%\uncode-e2e\`): `01-editor-c-run.png`, `02-editor-c-compile-error.png`, `03-editor-python-run.png`, `04-editor-java-run.png`, `05-editor-cpp-run.png`, `06-editor-js-run.png`, `07-workspace-created-c.png`, `08-workspace-tests.png`, `09-workspace-account.png`, `10-debug-c-paused.png`, `11-debug-python-paused.png`, `12-debug-java-paused.png`, `13-debug-java-running.png`, `14-compilers.png`, `mobile-editor.png`, `mobile-workspace.png`, `mobile-debug.png`, `mobile-compilers.png`.

**Code touched in V3.4 (repairs to the existing project, no rewrite):**

- `uncode/runner/`: `Dockerfile` (real toolchain image, compiled JDI driver), `server.ts` (loopback HTTP API, validation, concurrency queue, endpoints), `runner.ts` (Docker sandbox runner, stages, limits, cleanup), `languages.ts`, `debug.ts` (session cap accounting with exited sessions, ready/pausing state machine, repeated SIGINT pause, kill retry, watch sanitizing, container flags), `gdbdrv.py`, `pydbg.py`, `JavaDbg.java` (breakpoints, steps, watches, exceptions), `store.ts` (SQLite accounts/projects/history), `*.test.ts` (expanded to 97 real-Docker tests).
- `uncode/web/`: `app/components/CodeEditor.tsx` (bundled ESM Monaco + bundled module workers), `app/page.tsx` (mobile editor height), `app/debug/page.tsx`, `app/workspace/page.tsx`, `app/compilers/page.tsx`, `app/components/OutputPanel.tsx`, `Header.tsx`, `theme.tsx`, `app/lib.ts`, `app/compare.ts`; removed `scripts/sync-monaco.mjs` and `public/monaco/`; `package.json`, `.gitignore`.
- `uncode/`: `setup.ps1`, `start.ps1`, `setup.sh`, `start.sh`, `README.md`, `.github/workflows/ci.yml`, this report.
- No AI, ML, LLM, AI APIs, API keys or external services were added. V3.5 / V4 were not started.

---

## 15. Final status table

| Section | Status |
| --- | --- |
| 1. V3.3 feature inspection / classification | `VERIFIED` (section 11) |
| 2. Real Windows environment check | `VERIFIED` (section 2) |
| 3. Worker image with gcc, g++, gdb, python3, javac, java, node | `INSTALLED`, `VERIFIED` (sections 3–4) |
| 4. C GDB / Python bdb / Java JDI debugging through real Docker | `VERIFIED` (section 7); Java Pause `NOT IMPLEMENTED` and displayed |
| 5. Docker execution for C, C++, Python, Java, JavaScript | `VERIFIED` (sections 5–6) |
| 6. Sandbox security controls | `VERIFIED` (section 9); CPU limit `CONFIGURED` |
| 7. Frontend production build and browser testing | `VERIFIED` (section 8); in-app Qoder browser `BLOCKED` (no viewport), real Chrome used |
| 8. End-to-end workflow (start → workspace → project → language → code → compile → run → stdin/stdout/stderr → breakpoint → debug → step → inspect → stop) for C, Python, Java | `VERIFIED` (sections 6–8) |
| 9. `setup.ps1` / `start.ps1` / `setup.sh` / `start.sh` | `VERIFIED` (section 10); CI workflow `IMPLEMENTED` only |
| 10. UI improvements (no decorative controls, limitations shown) | `VERIFIED` (sections 7–8) |
| 11. V3.4 completion report | This document |
| 12. V3.5 / V4 | NOT STARTED (per instructions) |
