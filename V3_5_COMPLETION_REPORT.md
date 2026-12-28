# UNCODE V3.5 — Completion Report

**Date:** 2026-12-27
**Scope:** "UNCODE V3.5 — PROFESSIONAL IDE EXPANSION" (Phases 1–10) applied to the existing UNCODE V3.4 project.
**Verdict:** V3.5 is implemented and verified on this machine against real Docker workers and a real browser. The automated suite grew from 97 to **150 tests — 150 passed, 0 failed, 0 skipped (313.6 s)**, and **152/152 browser end-to-end checks** passed against the production build in headless Google Chrome. All five languages (C, C++, Python, Java, JavaScript) now have genuine debugging in the same `/debug` page. **V3.6 has not been started** (V3.5 is ready for your validation first).

### Status labels used in this report

| Label | Meaning |
| --- | --- |
| `VERIFIED` | The actual workflow was run and its output observed (real Docker worker and/or real browser against the production build) |
| `TESTED` | Exercised by an automated test in the runner suite against the real `uncode-worker` container |
| `IMPLEMENTED` | Code exists and is wired into the UI/API, but not independently exercised beyond the tests cited |
| `CONFIGURED` | A limit, flag or timer is set in code/container flags; not proven by a dedicated timing test |
| `BLOCKED` | Could not be executed because an external precondition is missing (stated explicitly) |
| `FAILED` | A run failed and was not resolved |
| `NOT IMPLEMENTED` | Deliberately not built (and, where relevant, surfaced in the UI) |

---

## 1. Summary of evidence

| Item | Result | Status |
| --- | --- | --- |
| Phase 1 baseline | Existing suite: 97 tests / 97 pass / 0 fail / 0 skip (178.2 s); production build exit 0 (compiled 7.2 s, TypeScript OK) | `VERIFIED` |
| Final runner suite (real Docker) | 150 tests / 150 pass / 0 fail / 0 cancelled / 0 skipped / 313,615 ms | `VERIFIED` |
| Final production build | `next build` exit 0 — compiled 6.7 s, TypeScript 2.1 s, 6 routes (`/`, `/editor`, `/debug`, `/workspace`, `/compilers`, `/_not-found`) | `VERIFIED` |
| Browser E2E (production build, headless Chrome 159, fresh DB) | 6 suites, **152 / 152 checks passed**, 0 unexpected console errors, 0 leftover containers | `VERIFIED` |
| C++ debugger (GDB 17.1) | Runner tests + browser E2E (breakpoints, steps, variables, arrays/pointers/vector/globals, watches, SIGSEGV, pause) | `VERIFIED` |
| JavaScript debugger (Node.js Inspector Protocol, Node 22.22.1) | Runner tests + browser E2E (breakpoints, steps, scopes, watches, exceptions uncaught/all/none, pause, loopback-only inspector) | `VERIFIED` |
| C / Python / Java debuggers (regression on the rebuilt `/debug` page) | Runner tests (all 97 V3.4-baseline tests still pass) + browser E2E (26 checks) | `VERIFIED` |
| Interactive terminal | Runner tests (12) + browser E2E (16 checks) | `VERIFIED` |
| File explorer + multi-file editing | Runner tests (8 project tests) + browser E2E (editor 31 + editor2 28 checks) | `VERIFIED` |
| Dashboard | Browser E2E (16 checks) + project persistence tests | `VERIFIED` |
| Editor improvements (diagnostics, settings, auto save, find/replace, go to line, shortcuts, draft recovery) | Browser E2E (editor2 28 checks) + `web.test.ts` (11) | `VERIFIED` |
| Security limits (CPU, memory, pids, network, filesystem, output, concurrency, cleanup, path validation) | `sandbox.test.ts` (15), `projects.test.ts`, `recovery.test.ts`, `server.test.ts` | `VERIFIED` |
| Dependency audit | `npm audit --omit=dev` in `web`: **0 vulnerabilities**; runner has **zero npm dependencies** | `VERIFIED` |
| Docker image vulnerability scan | `docker scout v1.27.0` installed, but `docker scout quickview uncode-worker:latest` exits 1: *"Log in with your Docker ID or email address to use docker scout."* | `BLOCKED` (needs Docker ID login — your action) |
| No AI / ML / LLM / API keys | Code inspection: no AI SDKs, no model calls, no external services; runner has no dependencies; web dependencies are Next.js, React, Tailwind, Monaco only | `VERIFIED` |
| Local-only | Runner `127.0.0.1:4000`, web `127.0.0.1:3000`; nothing exposed to a network | `CONFIGURED` |

---

## 2. Phase 1 — Baseline

Run before any V3.5 file was modified:

- `cd runner && npm test` → **tests 97, pass 97, fail 0, cancelled 0, skipped 0**, duration 178,232 ms (log `/tmp/v35-baseline-tests.log`, `TESTS_EXIT=0`).
- `cd web && npm run build` → exit 0, "Compiled successfully in 7.2s", TypeScript OK (log `/tmp/v35-baseline-build.log`, `BUILD_EXIT=0`).

No regression was introduced: every V3.4 test still runs and passes inside the final 150-test suite (`runner.test.ts`, `store.test.ts`, `web.test.ts`, `sandbox.test.ts`, `server.test.ts`, `debug.test.ts`).

---

## 3. Features implemented (Phases 2–7)

### Phase 2 — C++ debugger (GDB) — `VERIFIED`

- New driver `runner/gdbdrv.py` runs inside `uncode-worker`; C++ is compiled with `g++ -g -O0 -std=c++17 … -o /tmp/a.out` and debugged with `gdb -q -nx --batch -x _gdbdrv.py /tmp/a.out`.
- Supported: source breakpoints, continue, pause (`SIGINT` to the container's gdb, repeated until it stops), step into / over / out, local and global variables, arrays, pointers (with dereferenced child `*p`), references, `std::vector` (shown as raw structure/`std::vector of length N`), call stack, watches (expressions evaluated in the top frame), runtime errors (`signal SIGSEGV`, `signal SIGABRT`) for inspection, stop and cleanup.
- Multi-file C++ projects: breakpoints and stack frames use project-relative paths.
- Integrated into the existing `/debug` page: the editor shows "Debug in GDB" for C and C++ files; GDB-specific notice about `-g -O0` and raw STL display.

### Phase 3 — JavaScript debugger (Node.js Inspector Protocol) — `VERIFIED`

- New in-container driver `runner/jsdbg.mjs` (zero dependencies) starts the program under Node 22 with `--inspect=127.0.0.1:9229` **inside the network-isolated container** and speaks CDP to it over the container's loopback. The inspector port is never published (`-p` is never used) and the browser never talks to it; the runner only exchanges newline-delimited events/commands over the container's stdin/stdout.
- Supported: source breakpoints (including `require`d local files), continue, pause (`Debugger.pause`), step into / over / out, call stack, local variables, scope inspection (local / closure / global), objects, arrays, watches (with `ReferenceError` shown as an error), exception breakpoints (**Uncaught exceptions** default, **All exceptions**, **Never**), runtime error inspection, session termination and cleanup.
- Tested with real JS programs: functions, loops, recursion, objects, arrays, nested `require`, handled and uncaught exceptions, tight loop pause.
- The `/debug` page shows a `Pause on exceptions` selector for JavaScript and explains the isolated V8 inspector.

### Phase 4 — Interactive terminal — `VERIFIED`

- New runner module `runner/terminal.ts` (`/term/*` endpoints, up to **4 concurrent sessions**, 429 beyond that) and new UI component `web/app/components/TerminalPanel.tsx` (the **Terminal** tab of the editor's bottom panel).
- It runs the active project file inside a Docker worker as an interactive **program console** — not a host shell, and not a static text view. stdin lines are forwarded to the process's stdin; stdout and stderr stream live; status line shows `Running · N s · timeout T s` or the terminal state; exit code and reason are shown (`Exited with code 0`, `Stopped by user (exit code 137)`, `Timed out after Ns`, output limit, compile error `exit code 125`).
- Controls: Start terminal, **Ctrl+C** (delivers `SIGINT` to the process — Python prints `KeyboardInterrupt`, exit 130), **Stop** (`docker kill`, exit 137), **Clear** (active session only), timeout selector **60 / 300 / 600 s**, session tabs (multiple sessions with preserved output), close session.
- Limits: 1,000,000 bytes of output per session (a flooding program is stopped with reason `output_limit`), 65,536 bytes per stdin request and 1,000,000 bytes cumulative per session, 120 s idle timeout (`CONFIGURED`), HTTP request body cap 400,000 bytes.
- Cleanup: terminated sessions are removed 60 s after they end; leaving the editor stops the running container (`beforeunload`); containers are named `uncode-term-*` with label `uncode.role=terminal`.

### Phase 5 — Professional file explorer — `VERIFIED`

- Project file tree in the editor sidebar with folders and nested files; create file, create folder (nested paths like `src/utils` create intermediate folders), rename file/folder, delete file/folder (with confirmation for folders), name filter, open files in tabs, close tabs, unsaved-change dots on tabs and tree entries, **Save all**.
- Multi-file editing with independent content per tab; project-wide text search across all files with results that open the file at the match.
- Runner-side project storage (`/projects/*` in `runner/projects.ts`, new `runner/paths.ts`): up to 20 files, ≤ 300,000 chars of files JSON, ≤ 50 folders, ≤ 200 projects; names trimmed 1–80 chars with no control characters.
- Path safety: absolute paths, `..`, drive letters, control characters and Windows reserved names are rejected on both the web side (`web/app/lib.ts`) and the runner (`runner/paths.ts`); a shared-corpus test proves the two validators agree and that no path can escape its workspace.

### Phase 6 — Dashboard — `VERIFIED`

- New landing page at `/` (`web/app/page.tsx`): recent projects ordered by last opened time (language badge, file count, "Opened …"), create new project (name + language template: C, C++, Python, Java, JavaScript — five template cards select the language and "Use" creates directly), open existing project, project search by name or language (case-insensitive), rename, delete (with confirmation), "Open scratch editor". All controls call the real local project API; persistence survives reload and runner restart.

### Phase 7 — Editor improvements — `VERIFIED`

- Monaco integration kept bundled (ESM workers, no CDN); C, C++, Python, Java, JavaScript language modes.
- Toolbar: **Find** (`Ctrl+F`), **Replace** (`Ctrl+H`), **Go to line** (`Ctrl+G`), **Minimap** toggle, **Save all** (`Ctrl+S`), **Run** (`Ctrl+Enter`), **Compile**, **Stop**.
- Settings bar: font size, tab size, minimap, word wrap, auto save — persisted in `localStorage` and re-applied on reload. Auto save is off by default; when on it saves the project 1.5 s after the last edit (browser test observed the saved status ~1.3 s after the edit).
- Compiler diagnostics: new `web/app/diagnostics.ts` parses real GCC/G++ errors and warnings (with columns), `javac` errors, Python `compile()` `SyntaxError` and `node --check` `SyntaxError`; listed in the **Problems** tab with file/line, clickable to open the file and move the cursor; error/warning lines are underlined with Monaco markers; editing the file clears stale problems.
- Draft recovery: unsaved edits are mirrored to a local draft; reloading with unsaved changes offers **Restore changes** / **Discard** and warns on unload.
- Honest scope: there is no language server, so no autocomplete, hover, rename symbol or semantic navigation. The Problems tab shows real compiler diagnostics only.

---

## 4. Test totals

### 4.1 Runner suite — `cd runner && npm test` (real Docker, `node --test --test-concurrency=1`)

Final log: `/tmp/uncode-e2e/final-runner-tests.out`

```
tests 150 · pass 150 · fail 0 · cancelled 0 · skipped 0 · todo 0 · duration_ms 313615.5546
```

| Test file | Tests | What it covers |
| --- | ---: | --- |
| `runner.test.ts` | 54 | 36-case compile/run matrix (C, C++, Python, Java, JavaScript × success/compile error/runtime error/timeout/output limit), exit-code pass-through, compile-only, multi-file C, syntax error, concurrent runs, missing image/binary, tool versions, request validation |
| `debug.test.ts` | 22 | V3.4 debugger tests retained and extended: C, Python, Java, C++, JavaScript breakpoint/recursion/watch/step-out/exit, two separate sessions, C steps + arrays + pointers + stdin + SIGSEGV + pause, Python steps/containers/exception/pause/3-session limit, Java exception/steps/statics/arrays/watches, unknown language rejected |
| `debug-v35.test.ts` | 11 | C++ locals/globals/arrays/pointers/references/`std::vector`/watches/steps; C++ nested multi-file; C++ SIGSEGV + SIGABRT inspection; C++ pause/continue/stop; JS locals/scopes/objects/arrays/watches; JS steps; JS exception breakpoints uncaught/all/none; JS pause during loop; JS nested `require`; JS inspector loopback-only and no published port; mixed C++/JS/Python concurrent sessions and the 3-session cap |
| `projects.test.ts` | 8 | Templates for 5 languages; templates compile + run in Docker; create validation; nested files/folders normalized; paths cannot escape workspace; open/rename/delete/search/recency; 200-project cap; persistence across runner restarts |
| `recovery.test.ts` | 2 | Orphaned debug/terminal containers from a dead runner are removed on restart while projects survive; stale terminal temp dirs swept on startup while fresh ones are kept |
| `sandbox.test.ts` | 15 | Non-root/no caps/read-only kernel limits; run flags; network disabled; root and `/w` read-only; compile stage writable; memory limit; process limit; file-size and `/tmp` limits; cleanup after every outcome; run isolation; debug flags for Python/Java/C++/JavaScript; CPU quota |
| `server.test.ts` | 9 | Health/validation; run/stop/duplicate ids; compile; concurrency cap 4 + queue overflow; accounts/projects/history; debug endpoints; compilers endpoint; local projects over HTTP; interactive terminal over HTTP; project ownership privacy; authentication; history; path traversal/option injection |
| `store.test.ts` | 6 | Python syntax-error compile, templates, output comparison, etc. |
| `terminal.test.ts` | 12 | Interactive stdin/live stdout, live stderr + non-zero exit, C unbuffered prompt + two `scanf`s, JS prompt, stop + cleanup, timeout, output limit, compile error 125, signals, validation, concurrent sessions + cap of four, terminal container flags |
| `web.test.ts` | 11 | `parseDiagnostics` for GCC/G++/Python/javac/node + noise/adversarial/cap 100; path validation mirrors `runner/paths.ts`; `allDirs`; project name/language/recency; saved/draft comparison |

Comparison with the V3.4 baseline (97 tests, 178.2 s): +53 tests, final duration 313.6 s. Duration grew because the new suites intentionally run real timeout, pause, concurrency, crash-recovery and CPU-quota scenarios.

### 4.2 Browser end-to-end — 152 checks, 152 passed

| Suite | Checks | Result | Result file |
| --- | ---: | --- | --- |
| Dashboard (`e2e-v35-dashboard.mjs`) | 16 | 16 / 16 | `/tmp/uncode-e2e/e2e-v35-dashboard.json` |
| Editor: explorer, tabs, search, multi-file (`e2e-v35-editor.mjs`) | 31 | 31 / 31 | `e2e-v35-editor.json` |
| Editor: run/compile/problems/settings/auto-save/recovery (`e2e-v35-editor2.mjs`) | 28 | 28 / 28 | `e2e-v35-editor2.json` |
| Interactive terminal (`e2e-v35-terminal.mjs`) | 16 | 16 / 16 | `e2e-v35-terminal.json` |
| Debugger: C++ (GDB) + JavaScript (Node inspector) (`e2e-v35-debug.mjs`) | 35 | 35 / 35 | `e2e-v35-debug.json` |
| Debugger: C (GDB) + Python (bdb) + Java (JDI) (`e2e-v35-debug-legacy.mjs`) | 26 | 26 / 26 | `e2e-v35-debug-legacy.json` |
| **Total** | **152** | **152 / 152** | |

These JSON files are written by the suites themselves into `%TEMP%\uncode-e2e` (Git Bash `/tmp/uncode-e2e`). The final runner-suite log is `final-runner-tests.out` in the same folder.

---

## 5. Browser test results

**Harness:** real Google Chrome (Chrome/159.0.8154.113) driven over the DevTools Protocol from `%TEMP%\uncode-e2e\cdp.mjs`; the app served by `npm start` (Next.js 16.5.3 production build, final source state) at `http://127.0.0.1:3000`; runner at `http://127.0.0.1:4000` with a fresh SQLite DB (`e2e-v35-final.db`). Each suite clears `localStorage`, creates real projects through the dashboard, edits files through Monaco, saves to the runner database, and drives real Docker debug/terminal sessions.

### 5.1 Dashboard — 16 / 16

Heading and empty state; five language templates; template card selects the language; Create project opens the editor with the template file (`main.py` tab); created project appears in Recent projects; "Use" on a template card creates a second project and opens it; most recently opened is first; search filters by name and by language, case-insensitively; empty state; clearing search restores the list; rename persists; delete asks for confirmation and removes the row; list persists across reload; Open existing project opens it in the editor; no browser console errors.

### 5.2 Editor — 31 / 31

Initial state (one tab, no unsaved changes, `main.py` tree); nested folder `src/utils` creates both levels; new nested file opens in a tab with a dirty indicator and appears in the tree; **Save all** persists file + folders to the runner DB and clears the indicator; three open tabs; switching tabs keeps edits and selects the clicked file; only the edited file is dirty; closing the active tab activates a neighbour and keeps the file in the explorer; reopening from the explorer restores the tab; project-wide search finds matches across folders; clicking a result opens the file (including a different file); empty result state; explorer filter narrows the tree and clears; renaming a file updates the tree, tab and dirty state; renaming a folder moves its files; renames persist on the server; invalid paths (traversal, reserved names) are rejected with a notice; deleting the selected file closes its tab; deleting a folder asks for confirmation and removes its files; deletions persist; reload restores files, folders, tabs and saved state from the server; "Open scratch editor" clears the project and opens the scratch workspace with the default Python file; no console errors.

### 5.3 Editor phase-7 features — 28 / 28

- Run executes the project file with stdin, shows `run stage · exit code 0 · 543 ms` and the output; no problems listed.
- `Ctrl+Enter` runs the active file again with new stdin (`582 ms`, exit 0).
- A broken file populates the Problems panel (`broken.py:3 SyntaxError: invalid syntax`), switches to it, highlights the line with a squiggle marker; clicking the problem opens the file and moves the cursor; editing clears the problem and marker; compiling the fixed file reports `compile stage · exit code 0 · 686 ms` with no diagnostics.
- Font-size control resizes the editor and persists; minimap checkbox enables the Monaco minimap; toolbar Minimap toggle turns it off and syncs the setting; word wrap changes visual rows and turns off again.
- Two dirty files before `Ctrl+S`; `Ctrl+S` saves to the runner DB without a dialog.
- Auto save checkbox enables the setting; an edit is written to the runner DB without clicking Save (`Auto-saved at …`, ~1.3 s); settings persist across reload and are re-applied; turning auto save off works; a clean reload shows no recovery banner.
- Unsaved edits are mirrored to a draft; reloading warns (`beforeunload`) and offers Restore/Discard; Restore brings the edit back dirty and it saves; Discard keeps the saved file; clean reload afterwards shows no banner.
- No unexpected console errors/exceptions.

### 5.4 Interactive terminal — 16 / 16

Starts with "No session", disabled input and the program-console notice; Start terminal opens `#1 python main.py` with running status and `timeout 300 s`; stdin "Ada" yields live stdout `hello Ada` while still running; input clears after send and stays enabled; second input `1 2 3` yields `sum 6`, `[Exited with code 0]` and disables input; a second session starts alongside the first and becomes active; **Ctrl+C** interrupts the loop (`KeyboardInterrupt`, `[Exited with code 130]`); switching session tabs shows each session's own preserved output/status; a third session runs alongside two exited ones; **Stop** terminates the container (`Stopped by user (exit code 137)`, input disabled); **Clear** empties only the active session; closing all sessions returns to idle; a real Docker container (`uncode.role=terminal`) runs during the session; leaving the editor stops that container; no console errors.

### 5.5 Debugger — C++ and JavaScript — 35 / 35

See section 6.

### 5.6 Debugger — C, Python and Java (on the same `/debug` page) — 26 / 26

See section 6.

### 5.7 Screenshots (from the final browser runs)

In `%TEMP%\uncode-e2e`:

- `v35-01-dashboard-empty.png`, `v35-03-dashboard-projects.png` — dashboard
- `v35-02-editor-project.png`, `v35-04-editor-tree.png`, `v35-05-editor-after-edits.png` — editor and explorer
- `v35-06-diagnostics.png`, `v35-09-editor-run.png`, `v35-10-recovery.png`, `v35-11-settings.png` — problems, run output, draft recovery, settings
- `v35-12-terminal-interactive.png`, `v35-13-terminal-sessions.png` — terminal
- `v35-14-debug-cpp.png`, `v35-15-debug-cpp-error.png`, `v35-16-debug-cpp-paused.png` — C++ GDB
- `v35-17-debug-js.png`, `v35-18-debug-js-exception.png`, `v35-19-debug-js-paused.png` — JavaScript inspector
- `v35-20-debug-c.png`, `v35-21-debug-python.png`, `v35-22-debug-java.png` — C, Python, Java

---

## 6. Debugger results — all five languages

Every scenario below ran against the real `uncode-worker:latest` image (GCC/G++ 15.2.0, GDB 17.1, Python 3.14.4, OpenJDK 21.0.13.1, Node 22.22.1). All debug containers use `--network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges --user=65534:65534 --memory=512m --cpus=1 --pids-limit=64` (128 for JDI) and are removed after the session.

### 6.1 C — GDB (`gdbdrv.py` inside the container) — `VERIFIED`

| Layer | Evidence |
| --- | --- |
| Runner tests (`debug.test.ts`) | breakpoint, recursion, watch, step out, exit; two sessions separate; step into/over/out with locals, globals, arrays, pointers and watches; stdin while debugging; SIGSEGV stops for inspection and exits 139; pause → continue hits breakpoint → stop cleans up (container removed) |
| Browser E2E (6 checks) | "Debug in GDB" link; gutter click adds `main.c:10`; Start stops at `main.c:10 in main()` with stack `main() · main.c:10`, Variables `x = 10`, `n = 5`, `arr : int [3] = {1, 2, 3}` with elements, `*p : int = 10`; watches `*p = 10`, `x + n = 15`; Step into enters `add()` and Step over computes `total = 15` on `main.c:4` with stack `add() · main.c:4 | main() · main.c:10`; Step out returns to `main()` `main.c:11` with `sum = 15`, Continue prints `15 2 10`, exit 0, `Session closed`, container removed |

### 6.2 C++ — GDB — `VERIFIED`

| Layer | Evidence |
| --- | --- |
| Runner tests (`debug-v35.test.ts` + `debug.test.ts`) | locals, globals, arrays, pointers, references, `std::vector`, watches, step into/over/out (1.62 s); nested multi-file project breakpoints and stack paths (1.08 s); SIGSEGV and SIGABRT stop for inspection (2.19 s); pause a running loop → continue hits breakpoint → stop cleans up (1.55 s); breakpoint/recursion/watch/step out/exit and two separate sessions in `debug.test.ts`; sandbox debug flags for C++ |
| Browser E2E (18 checks) | editor link "Debug in GDB"; gutter breakpoint `main.cpp:14`; 6 watches queued before start show "not paused"; Start stops at `main.cpp:14 in main()`; Variables show `x = 10`, `n = 5`, `arr : int [3] = {1, 2, 3}`, pointer `p` with `*p : int = 10`, reference `r = 10`, `v : std::vector<int, std::allocator<int> > = std::vector of length 3 …`, global `g : int = 7` tagged `global`; watches `*p = 10`, `g = 7`, `arr[2] = 3`, `r = 10`, `v[1] = 5`, `x + n = 15`; Step into → `add() · main.cpp:5` with `a = 10`, `b = 5`; Step over → `main.cpp:6` `total = 15`; Step out → `main() · main.cpp:15` `sum = 15` with watches re-evaluated; Continue prints `15 5 7 10`, exit 0, `Session closed`, container removed; runtime error: `*p = 1` with `int *p = nullptr` → `Paused: signal SIGSEGV` at `main.cpp:5 in main()`, `p : int * = 0x0`, watch `*p` shown as an error (`Cannot access memory at address 0x0`, amber), console keeps stdout `before`; Continue → exit 139, container removed; pause: running `while (true) { i++; }` → Pause → `Paused: paused` at `main.cpp:4 in main()`, watch `i` a live integer (`9555320883`), Variables show `i`; Continue → Running; Stop → `Session closed`, status "Not debugging", Start re-enabled, container removed |

### 6.3 Python — bdb (`pydbg.py` inside the container) — `VERIFIED`

| Layer | Evidence |
| --- | --- |
| Runner tests (`debug.test.ts`) | breakpoint, recursion, watch, step out, exit (1.06 s); two sessions separate; step into/over/out with locals, globals, containers and watches; uncaught exception pauses with a clean traceback; pause → continue hits breakpoint; SystemExit code and stdin; three-session limit, stop closes session and removes container |
| Browser E2E (7 checks) | "Debug in bdb" link; breakpoint `main.py:10`; Start stops at `main.py:10 in main()` with stack `main() · main.py:10 | <module>() · main.py:13`; Variables `x : int = 10`, `n : int = 5`, `arr : list = [1, 2, 3]` with elements, `info : dict` expanded; watches `n * 2 = 10`, `arr[2] = 3`; Step over → `main.py:11` with `total = 15`; Continue prints `15 2 dev`, exit 0, `Session closed`, container removed |

### 6.4 Java — JDI (`JavaDbg.java` inside the container) — `VERIFIED`

| Layer | Evidence |
| --- | --- |
| Runner tests (`debug.test.ts`) | breakpoint, recursion, watch, step out, exit (3.17 s); two sessions separate; hidden-exception inspection with locals and array watch; step into and step over; statics, `this`, arrays and unsupported watch expressions ("Cannot evaluate") |
| Browser E2E (10 checks) | "Debug in JDI" link; page shows the Java notice ("Pause is not supported for Java (JDI)…") and watch hint, Pause button is **disabled** with title "Pause is not supported by the Java debugger (JDI)"; gutter breakpoint `Main.java:10`; Start stops at `Main.java:10 in main()`; Variables `x : int = 10`, `arr : int[] = length 3` with elements `0..2 = 1, 2, 3`, `args`, static field `g : int = 7` tagged `static`; watches `x = 10`, `arr[1] = 2`; Step into → `add() · Main.java:4` with stack `add() · Main.java:4 | main() · Main.java:10`, `a = 10`, `b = 5`; Step over → `Main.java:5` `total = 15`; Step out → `main() · Main.java:11` `sum = 15`; Continue prints `15 2 7`, exit 0, `Session closed`, container removed |

### 6.5 JavaScript — Node.js Inspector Protocol (`jsdbg.mjs` inside the container) — `VERIFIED`

| Layer | Evidence |
| --- | --- |
| Runner tests (`debug-v35.test.ts` + `debug.test.ts`) | locals, scopes, objects, arrays, watches (1.96 s); step into/over/out with call stack (1.78 s); exception breakpoints for uncaught / all / none (4.60 s); pause during a loop, continue hits breakpoint, stop terminates the session (1.89 s); nested `require` breakpoints and stack paths (1.40 s); **inspector listens on container loopback only and no port is published** (2.20 s); breakpoint/recursion/watch/step out/exit and two separate sessions in `debug.test.ts`; sandbox debug flags for JavaScript |
| Browser E2E (18 checks) | editor link "Debug in Node inspector"; exception selector defaults to "Uncaught exceptions" with options Uncaught/All/Never and the page notice explaining the isolated V8 inspector; gutter breakpoint `main.js:7`; Start stops at `main.js:7 in main()` with stack `main() · main.js:7 | <anonymous>() · main.js:10`, Variables `x : number = 10`, watch `x = 10`, watch `a + 1` shown as an error (`ReferenceError: a is not defined`); Step into → `add() · main.js:2` with `a = 10`, `b = 5` (no `x` in scope), watch `a + 1 = 11`; Step over → `main.js:3` `total = 15`; Step out → `main() · main.js:8` `y = 15` with `x = 10` re-evaluated; Continue prints `15` (`in main()15` in the console log), exit 0, `Session closed`, container removed; exceptions: with "All exceptions", Start pauses on the handled `Error: ignored` at `handled() · main.js:6` before `caught ignored` is printed, Continue pauses on the uncaught `TypeError: bad` at `fail() · main.js:2` with `main.js:12` in the stack, Continue exits with code 1 and stderr `TypeError: bad`, container removed; pause: `spin()` infinite loop → Pause → `Paused: paused` at `spin() · main.js:3`, `i : number = 597591053`; Stop closes the session and removes the container |

### 6.6 Debugger limitations (as displayed and as observed)

- **Java Pause** — `NOT IMPLEMENTED` (synchronous JDI driver); disabled button + on-page notice.
- **Java watches** — names, `this`, fields and array indexes (`x`, `this.base`, `arr[1]`, `arr.length`) only; arbitrary expressions show "Cannot evaluate". Array/object watches show `length N` / the type; expand in Variables for elements/fields.
- **Java inspector port** — none; JDI runs in-process inside the container (no socket).
- **JavaScript inspector** — loopback-only inside the container; V8 `Debugger.pause` takes effect at the next function call or loop back-edge, so it cannot interrupt a tight synchronous top-level loop (pause inside `spin()` is verified).
- **C / C++** — `step out` (GDB `finish`) lands at the call site; one more `step over` completes the assignment. After stepping into a function, `Continue` may skip the breakpoint on the calling line (GDB behaviour) — use `Step out`. STL containers are shown as raw structure fields.
- **Watches** are evaluated in the top frame on pause. GDB watch failures (`Cannot access memory at address 0x0`, `No symbol …`) and JS/Python errors are shown in amber as errors.
- **Idle timeouts** — debug session idle 60 s, terminal idle 120 s: `CONFIGURED` (not exercised with real elapsed time).
- **Session caps** — debug 3 concurrent (429 "Too many debug sessions"), terminal 4 (429 "Too many terminal sessions"): tested.

---

## 7. Security and performance (Phase 8)

### 7.1 Container hardening

Same flags for run, compile, debug and terminal (`runner/runner.ts`, `runner/debug.ts`, `runner/terminal.ts`):
`--network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges --user=65534:65534 --memory=512m --memory-swap=512m --cpus=1 --pids-limit=64 --ulimit fsize=10000000 --tmpfs /tmp:size=64m,exec` plus a read-only bind mount of the job's workspace and an ephemeral writable copy for compile output. No Docker socket is mounted; no host compiler or interpreter is ever invoked.

### 7.2 Security tests (`sandbox.test.ts`, `projects.test.ts`, `recovery.test.ts`, `server.test.ts`)

| Control | Test | Result | Status |
| --- | --- | --- | --- |
| CPU enforcement | "CPU quota limits a multi-process workload to one core" — 4 Python worker processes each run a 1.5 CPU-s busy loop under `--cpus=1`; asserts total CPU 5.6–7.0 s, CPU/wall ratio 0.75–1.35, wall ≥ 5.0 s (≈ 1.5 s without quota) | Passed (7.6 s) | `VERIFIED` |
| Memory enforcement | "memory limit kills a runaway allocation" (512 MB) | Passed (2.1 s) | `VERIFIED` |
| Process limits | "process limit blocks a thread bomb" (`--pids-limit=64`) | Passed (4.5 s) | `VERIFIED` |
| Network isolation | "network access is disabled" (`--network=none`) | Passed (1.4 s) | `VERIFIED` |
| File-system restrictions | "root filesystem and /w are read-only while running"; "file size and /tmp size limits are enforced" (`fsize`, 64 MB tmpfs) | Passed (1.2 s / 1.3 s) | `VERIFIED` |
| Non-root / capabilities | "sandbox runs as non-root with no capabilities and read-only kernel limits"; "run container flags are enforced" | Passed (1.4 s / 2.1 s) | `VERIFIED` |
| Output limits | Run matrix `output_limit` cases for all 5 languages; terminal "output limit stops a flooding program" (1 MB); debug output cap 2 MB | Passed | `VERIFIED` |
| Debugger session isolation | "two sessions stay separate" for C, Python, Java, C++, JS; "mixed languages: concurrent cpp, javascript and python sessions stay separate and respect the cap"; JS "loopback only, no published port" | Passed | `VERIFIED` |
| Terminal isolation | "multiple concurrent sessions are isolated and capped at four"; "separate runs cannot see each other's temporary files" | Passed | `VERIFIED` |
| Concurrency caps | "concurrency is capped at 4 and the queue rejects overflow"; debug 3-session cap; terminal 4-session cap | Passed | `VERIFIED` |
| Cleanup | "containers and temp directories are cleaned up after every outcome" (13.6 s, all 5 languages); browser tests assert zero leftover `uncode.role=debug|terminal` containers | Passed | `VERIFIED` |
| Crash recovery | Orphaned debug/terminal containers removed on runner restart while projects survive (9.4 s); stale terminal temp dirs swept, fresh kept (0.49 s); projects persist across restarts | Passed | `VERIFIED` |
| Project ownership & path validation | Paths cannot escape workspace; web and runner validators agree on a shared corpus; traversal/reserved names rejected with a notice in the browser; "path traversal and option injection are rejected"; "projects persist and are private to their owner" | Passed | `VERIFIED` |
| No Docker control / debugger ports exposed | Runner and web bind `127.0.0.1` only; browser APIs only expose `/run`, `/compile`, `/stop`, `/debug/*`, `/term/*`, `/projects/*`; nothing publishes a container port | Code inspection + tests above | `VERIFIED` |

### 7.3 Dependency and image vulnerability checks

- `cd web && npm audit --omit=dev` → **found 0 vulnerabilities** (`VERIFIED`).
- `runner/package.json` declares **no dependencies** (Node 24 native TypeScript, zero npm packages) → nothing to audit (`VERIFIED`).
- `docker scout v1.27.0` is installed on the host, but `docker scout quickview uncode-worker:latest` failed with exit 1: *"Log in with your Docker ID or email address to use docker scout."* → image CVE scan `BLOCKED`. To unblock: run `docker login` (Docker ID) on this machine and re-run `docker scout quickview uncode-worker:latest` (or `docker scout cves`). No image-level CVE data is claimed here.

### 7.4 Performance results (this machine, warm image, real Docker, 2026-12-27)

| Measurement | Observed | Source |
| --- | --- | --- |
| Full runner suite (150 tests) | 313.6 s (baseline 97 tests: 178.2 s) | `final-runner-tests.out` |
| Typical successful run (compile + execute + cleanup) | C 1.36 s · C++ 2.76 s · Python 1.30 s · Java 2.31 s · JavaScript 1.52 s | `runner.test.ts` #0, #8, #15, #22, #29 |
| Compile-only checks | 0.71–1.45 s | `runner.test.ts` |
| Timeout enforcement (10 s test limit) | C 11.09 s · C++ 11.45 s · Python 10.99 s · Java 12.17 s · JavaScript 10.64 s (includes container start) | `runner.test.ts` #4, #13, #20, #27, #34 |
| Output-limit enforcement | 1.57 s (C) … 3.28 s (Java) | `runner.test.ts` |
| Template create + run for all 5 languages | 8.24 s | `projects.test.ts` |
| Debug session, breakpoint → program exit | C 0.91 s · C++ 1.17 s · Python 1.06 s · Java 3.17 s · JavaScript 1.33 s | `debug.test.ts` |
| C++ full GDB feature session (locals, vector, watches, steps) | 1.62 s | `debug-v35.test.ts` |
| C++ SIGSEGV/SIGABRT inspection pair | 2.19 s | `debug-v35.test.ts` |
| JS exception breakpoints (uncaught / all / none) | 4.60 s | `debug-v35.test.ts` |
| JS pause during loop | 1.89 s | `debug-v35.test.ts` |
| JS inspector loopback-only / no published port check | 2.20 s | `debug-v35.test.ts` |
| Mixed C++/JS/Python concurrent debug sessions | 2.93 s | `debug-v35.test.ts` |
| Terminal: Python interactive stdin → exit | 0.73 s | `terminal.test.ts` |
| Terminal: C prompt + two `scanf` inputs | 0.75 s | `terminal.test.ts` |
| Terminal: JS prompt | 0.86 s | `terminal.test.ts` |
| Terminal: stop + cleanup | 1.15 s | `terminal.test.ts` |
| Terminal: execution timeout (5 s test limit) | 5.37 s | `terminal.test.ts` |
| Terminal: output limit stops flooding program | 0.79 s | `terminal.test.ts` |
| Terminal: Ctrl+C / SIGINT reaches program | 1.58 s | `terminal.test.ts` |
| Terminal: 4 concurrent sessions capped | 2.28 s | `terminal.test.ts` |
| Crash recovery: orphan container sweep on restart | 9.41 s | `recovery.test.ts` |
| Startup sweep of stale terminal temp dirs | 0.49 s | `recovery.test.ts` |
| Browser: Python run stage (stdin → exit 0) | 543 ms, second run 582 ms | `e2e-v35-editor2.json` |
| Browser: compile stage | 686 ms | `e2e-v35-editor2.json` |
| Browser: auto save after edit (1.5 s debounce) | saved after ~1.27 s | `e2e-v35-editor2.json` |
| Web production build | compiled 6.7 s + TypeScript 2.1 s, 6 routes | `final-web-build.log` |
| Browser E2E, all 6 suites | each suite completes in roughly 1–3 minutes including real Docker sessions | suite `.out` files |

Defaults: run concurrency 4, queue 24 (cap 24 queued jobs), debug 3 concurrent (600 s limit), terminal 4 concurrent (60 / 300 / 600 s selectable), HTTP JSON body cap 400 KB.

---

## 8. Failed tests and defects found during V3.5

**Final runs: 0 failed tests, 0 failed browser checks, 0 skipped.** No test was silently skipped.

Defects found by the browser E2E work during V3.5 and fixed in the source:

1. **Go to line** did not focus the Monaco input when triggered from the toolbar — fixed by refocusing the editor before the action.
2. **Terminal elapsed timer** could display a negative value right after a session ended — fixed.
3. **GDB watch errors** (e.g. `Cannot access memory at address 0x0` on a null pointer, `No symbol …`) were rendered in the success colour instead of the error colour in `/debug` — fixed in `web/app/debug/page.tsx` (error pattern broadened). Found by the C++ SIGSEGV browser scenario; the full debugger suite was re-run after the rebuild.

Test-harness corrections (not application defects): expected GDB's `std::vector<int, std::allocator<int> >` type spelling; Monaco `innerText` uses non-breaking spaces; the Java limitation notice is rendered in the main panel rather than the sidebar; a C `Continue` from inside a stepped-into function skips the call-line breakpoint (GDB behaviour), so the test uses `Step out`.

---

## 9. Known limitations (honest)

- **No IDE intelligence**: no language server, autocomplete, hover documentation, go-to-definition, refactoring or semantic rename. The Problems tab shows real compiler/interpreter diagnostics only.
- **Java**: Pause unsupported; watches limited to names/fields/indexes; array/object watch values show `length N` / type only.
- **JavaScript**: `Debugger.pause` cannot interrupt a tight synchronous top-level loop; it pauses at the next function call or loop back-edge inside a running program.
- **C / C++**: `step out` stops at the call site (one extra `step over`); `Continue` after a step-into may skip the calling-line breakpoint; STL values are raw GDB fields.
- **Terminal is a program console**, not a shell: no shell commands, no file manager, only stdin to the active project file. This is intentional — unrestricted host shell access is not exposed through the web app.
- **Stop vs Ctrl+C**: Stop uses `docker kill` (exit 137); Ctrl+C delivers `SIGINT` (Python prints a `KeyboardInterrupt` traceback, exit 130). Programs that ignore `SIGINT` can only be stopped with Stop.
- **Orphan cleanup** of debug/terminal containers runs on runner startup; a runner crash leaves those containers until the next start (projects survive). Stale terminal temp dirs are only swept when older than 1 hour.
- **Draft recovery** is stored per browser (`localStorage`); drafts are not synchronized between browsers.
- **Auto save** has a fixed 1.5 s debounce and applies only to project files, not to the scratch editor.
- **Settings** (font size, tab size, minimap, word wrap, auto save) are per-browser `localStorage` preferences.
- **Single-user local deployment**: runner and web listen on loopback only; local accounts exist for saved projects/history, but the app is not hardened for public exposure.
- **Debug idle timeout (60 s)** and **terminal idle timeout (120 s)** are configured but not timing-tested.
- **Snapshot of evidence** lives in `%TEMP%\uncode-e2e` on this machine, not in the repository.

---

## 10. Features not implemented / not started

- **V3.6** — `NOT IMPLEMENTED` (per instruction: do not begin V3.6 until V3.5 has been validated by you).
- **AI / ML / LLM features and API keys** — `NOT IMPLEMENTED` by requirement.
- **IntelliSense / language servers / autocomplete / refactoring** — `NOT IMPLEMENTED` (the spec asked not to claim IDE intelligence the implementation does not support; the UI does not present these controls).
- **Java Pause** — `NOT IMPLEMENTED`, disabled button + on-page notice.
- **Host shell terminal** — `NOT IMPLEMENTED` by design (program console only).
- **Docker image CVE scan** — `BLOCKED` (Docker Scout requires a Docker ID login; see 7.3).
- **Multi-user remote hosting / TLS / public exposure** — `NOT IMPLEMENTED` (local-only until security is independently verified).

---

## 11. Files added or updated in V3.5

**Runner (`uncode/runner/`)**

- New: `jsdbg.mjs` (Node inspector driver inside the container), `terminal.ts` (interactive terminal sessions), `projects.ts` (project API/storage), `paths.ts` (path validation), `debug-v35.test.ts`, `terminal.test.ts`, `projects.test.ts`, `recovery.test.ts`
- Updated: `debug.ts` (C++/JS drivers, pause/stop state machine, container flags), `gdbdrv.py` (C++ support, signal stops), `pydbg.py`, `server.ts` (routes `/debug/*`, `/term/*`, `/projects/*`), `runner.ts`, `languages.ts`, `store.ts`, `templates.ts`, `debug.test.ts`, `sandbox.test.ts`, `server.test.ts`, `web.test.ts`
- Unchanged: `Dockerfile`, `package.json` (zero dependencies), `JavaDbg.java`

**Web (`uncode/web/`)**

- New: `app/components/TerminalPanel.tsx`, `app/diagnostics.ts`
- Updated: `app/page.tsx` (dashboard), `app/editor/page.tsx` (explorer, tabs, settings, problems, terminal tab, shortcuts, recovery), `app/debug/page.tsx` (five-language debugger UI, exception selector, notices, watch error styling), `app/lib.ts`, `app/layout.tsx`, `app/workspace/page.tsx`, `app/compilers/page.tsx`, `app/components/Header.tsx`

**Docs**

- `README.md` rewritten for V3.5; `V3_5_COMPLETION_REPORT.md` (this file).

No AI/ML/LLM packages, no API keys, no external services were added. The runner still has no npm dependencies; the worker image was not changed for V3.5 (`uncode-worker:latest`, sha256 `d84c2fa9c5d2…`, 1.41 GB, created 2026-12-27 13:00:55Z).

---

## 12. Reproducing and evidence

```
cd runner && npm test                                  # 150 tests, ~5 min, real Docker
cd web && npm run build && npm start                   # production build on 127.0.0.1:3000
cd runner && npm start                                 # runner on 127.0.0.1:4000 (separate shell)
node %TEMP%\uncode-e2e\e2e-v35-dashboard.mjs           # browser suites expect Chrome on CDP 9333
node %TEMP%\uncode-e2e\e2e-v35-editor.mjs
node %TEMP%\uncode-e2e\e2e-v35-editor2.mjs
node %TEMP%\uncode-e2e\e2e-v35-terminal.mjs
node %TEMP%\uncode-e2e\e2e-v35-debug.mjs
node %TEMP%\uncode-e2e\e2e-v35-debug-legacy.mjs
```

Browser suites start headless Chrome (`--remote-debugging-port=9333`, user-data-dir in `%TEMP%`), and read `BASE = http://127.0.0.1:3000`. Evidence files (in `%TEMP%\uncode-e2e`, Git Bash `/tmp/uncode-e2e`):

- `final-runner-tests.out` — full 150-test runner log (real Docker)
- `e2e-v35-dashboard.json / .out`, `e2e-v35-editor.json / .out`, `e2e-v35-editor2.json / .out`, `e2e-v35-terminal.json / .out`, `e2e-v35-debug.json / .out`, `e2e-v35-debug-legacy.json / .out`
- `v35-01 … v35-22` screenshots
- `final-web-build.log`, `/tmp/v35-baseline-tests.log`, `/tmp/v35-baseline-build.log`

---

## 13. Final status table

| Area | Status |
| --- | --- |
| Phase 1 baseline (97 tests + production build) | `VERIFIED` |
| Phase 2 C++ debugger (GDB) | `VERIFIED` (runner tests + browser E2E) |
| Phase 3 JavaScript debugger (Node inspector, loopback-only) | `VERIFIED` (runner tests + browser E2E) |
| Phase 4 Interactive terminal | `VERIFIED` (runner tests + browser E2E) |
| Phase 5 File explorer / multi-file editing | `VERIFIED` (runner tests + browser E2E) |
| Phase 6 Dashboard | `VERIFIED` (browser E2E + project tests) |
| Phase 7 Editor improvements | `VERIFIED` (browser E2E + web tests); IDE intelligence `NOT IMPLEMENTED` (not claimed) |
| Phase 8 Security limits (CPU, memory, pids, network, fs, output, isolation, cleanup, caps, paths) | `VERIFIED` |
| Phase 8 Dependency audit | `VERIFIED` (0 vulnerabilities, runner zero deps) |
| Phase 8 Docker image vulnerability scan | `BLOCKED` (Docker Scout requires Docker ID login) |
| Phase 9 Tests: 150/150 runner (real Docker), 152/152 browser E2E | `VERIFIED` |
| V3.4 functionality preserved | `VERIFIED` (all 97 baseline tests still pass) |
| Java Pause | `NOT IMPLEMENTED` (disabled button + notice) |
| Host shell access | `NOT IMPLEMENTED` (by design) |
| AI / LLM / API keys | `NOT IMPLEMENTED` (by requirement) |
| Phase 10 completion report | This document |
| V3.6 | `NOT IMPLEMENTED` — awaiting your validation of V3.5 |

**V3.5 is ready for your validation.**
