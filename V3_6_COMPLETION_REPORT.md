# UNCODE V3.6 — Completion Report

**Date:** 2026-12-28
**Scope:** "UNCODE V3.6 — LIMITATION ELIMINATION & PROFESSIONAL IDE EDITION" (Stages A–J) applied to the existing UNCODE V3.5 project.
**Verdict:** V3.6 is implemented and verified on this machine against real Docker workers and a real browser. The automated runner suite grew from 150 to **209 tests — 209 passed, 0 failed, 0 cancelled, 0 skipped (556.4 s / 9.3 min on the final code)**. The full suite was run four times: run 1 exposed 9 failures (8 LSP cleanup assertions tripped by a stale temp dir from an earlier killed session, and one JavaScript V8 heap-OOM race in the output-limit test program), both diagnosed and fixed; run 2 was clean (209 / 209, 708.4 s); run 3 hit 2 transient Docker-stall timeouts in the sandbox and server files, which re-ran clean on their own (26 / 26) and also passed in runs 1 and 2; run 4 on the final code was clean (209 / 209, 556.4 s). Details in section 11. **339 / 339 browser end-to-end checks** passed against the production build in headless Google Chrome (187 new V3.6 checks + all 152 V3.5 checks re-run on the V3.6 build). All five languages (C, C++, Python, Java, JavaScript) have real debuggers and real language servers. Stage H recorded **60 performance measurements** in real Docker; Stage G proved CPU quota enforcement with stress tests. The V3.5 completion report (`V3_5_COMPLETION_REPORT.md`) was **not modified**; this is a separate V3.6 report.

### Status labels used in this report

| Label | Meaning |
| --- | --- |
| `VERIFIED` | The actual workflow was run and its output observed (real Docker worker and/or real browser against the production build) |
| `TESTED` | Exercised by an automated test in the runner suite against the real `uncode-worker` container |
| `IMPLEMENTED` | Code exists and is wired into the UI/API, but not independently exercised beyond the tests cited |
| `CONFIGURED` | A limit, flag or timer is set in code/container flags; not proven by a dedicated timing test |
| `BLOCKED` | Could not be executed because an external precondition is missing (stated explicitly) |
| `NOT IMPLEMENTED` | Deliberately not built (and, where relevant, surfaced in the UI) |

---

## 1. Summary of evidence

| Item | Result | Status |
| --- | --- | --- |
| Stage A — V3.5 baseline audit | 150 tests / 150 pass / 0 fail / 0 skip (251.8 s), production build compiled 5.3 s, image `uncode-worker` 1.41 GB (`sha256:d84c2fa9…`); gap map against every V3.6 section → `V3_6_BASELINE_AUDIT.md` | `VERIFIED` |
| Final runner suite (real Docker, real compilers, real debuggers, real language servers) | **209 tests / 209 pass / 0 fail / 0 cancelled / 0 skipped / 556.4 s** (`v36g-final-tests4.log`). Earlier runs: run 1 209 tests / 200 pass / 9 fail (`v36g-final-tests.log`) — causes fixed and re-verified; run 2 209 / 209, 708.4 s (`v36g-final-tests2.log`); run 3 207 / 2 transient timeouts (`v36g-final-tests3.log`; the sandbox and server files re-ran 26 / 26, `v36g-rerun-sandbox-server.log`) — section 11 | `VERIFIED` |
| Final production build | `next build` exit 0 — `✓ Compiled successfully in 8.7s`, TypeScript 7.1 s, 8 static pages (`/`, `/compilers`, `/debug`, `/editor`, `/terminal`, `/workspace`, `/_not-found`) 953 ms (`v36f-web-build.log`) | `VERIFIED` |
| Browser E2E (production build, headless Chrome via CDP, fresh DB) | 11 suites, **339 / 339 checks passed**, 0 unexpected console errors, 0 leftover containers | `VERIFIED` |
| Stage B — Debuggers (C, C++, Python, Java, JavaScript) | Runner tests `debug-config` (7) + `debug` (22) + `debug-v35` (11) + `debug-v36` (15) + browser E2E `e2e-v36-debug` 28/28, `e2e-v35-debug` 35/35, `e2e-v35-debug-legacy` 26/26 | `VERIFIED` |
| Stage C — Language intelligence (clangd, pylsp, Eclipse JDT LS, typescript-language-server) | Runner tests `lsp.test.ts` (8) + browser E2E `e2e-v36-lsp` 38/38 | `VERIFIED` |
| Stage D — Editor and project management | Runner tests `stage-d.test.ts` (6), `web.test.ts` (15), `projects.test.ts` (8) + browser E2E `e2e-v36-editor` 51/51 + `e2e-v35-editor` 31/31 + `e2e-v35-editor2` 28/28 | `VERIFIED` |
| Stage E — Isolated project terminal subsystem | Runner tests `shell.test.ts` (14) + browser E2E `e2e-v36-terminal` 45/45 | `VERIFIED` |
| Stage F — Compiler and runtime manager | Runner tests `toolchains.test.ts` (3) + browser E2E `e2e-v36-compilers` 25/25 (17 / 17 checks verified in the image) | `VERIFIED` |
| Stage G — Security hardening and resource enforcement | `sandbox.test.ts` 16/16 (59.8 s, incl. two CPU stress tests), `V3_6_SECURITY_AUDIT.md` | `VERIFIED` |
| Stage H — Performance benchmarks | 60 recorded measurements, real Docker, warm image (`v36-bench.json` / `v36-bench.out`) — see section 10 | `VERIFIED` |
| Stage I — Regressions found and fixed | 1 real application regression fixed (`jsdbg.mjs` exit event) + earlier-stage fixes; see section 11. Final suite and browser suites re-run clean afterwards | `VERIFIED` |
| Dependency audit | `cd web && npm audit --omit=dev` → **found 0 vulnerabilities**; runner has **zero npm dependencies** | `VERIFIED` |
| Docker image vulnerability scan | `trivy` not installed; `docker scout quickview uncode-worker:latest` (Scout v1.27.0) exits 1: *"Log in with your Docker ID or email address to use docker scout."* | `BLOCKED` — not claimed clean |
| No AI / ML / LLM / API keys | Code inspection: no AI SDKs, no model calls, no external services; runner has no dependencies; web dependencies are Next.js, React, Tailwind, Monaco, xterm only | `VERIFIED` |
| Local-only | Runner `127.0.0.1:4000`, web `127.0.0.1:3000`; nothing exposed to a network. Not safe for public multi-user hosting (see section 12) | `CONFIGURED` |

---

## 2. Stage A — Baseline (V3.5 audit)

`V3_6_BASELINE_AUDIT.md` (140 lines) inspected the whole V3.5 repository before any V3.6 change: environment, the V3.5 test suite result (150 / 150, 251.8 s), the production build, the worker image, the runner HTTP API, the sandbox flags, and a requirement-by-requirement gap map for sections 2–11 of the V3.6 specification. V3.5 state at baseline:

- No language servers at all (no code intelligence); image had gcc/g++ 15.2, GDB, Python 3.14, OpenJDK 21, Node 22 — **missing** clang, clang++, clangd, JDT LS, pylsp, typescript-language-server, npm.
- Debugger gaps: no conditional/temporary breakpoints, no watchpoints, raw STL fields, **Java pause unsupported**, Java watches limited, no async JS frames.
- Editor gaps: no split view, themes only light/dark, no drag-and-drop move, no file history, no project settings, no problem navigation.
- Terminal was a program console only (stdin to the active file); no shell subsystem.
- Compiler manager had no Clang / Clang++ / OpenJDK 25 entries, no re-check, no install instructions.
- CPU enforcement was asserted by one test; no proof under heavier stress; no security audit document; image CVE scan blocked.

---

## 3. Features implemented (Stages B–G)

### 3.1 Stage B — Debugger limitations eliminated (spec section 2)

Every driver is a real debugging interface inside the Docker worker: GDB 17.1 (MI, `gdbdrv.py`) for C and C++, Python standard-library `bdb` (`pydbg.py`), JDI (`JavaDbg.java`, precompiled in the image), and the Node.js Inspector Protocol / V8 (`jsdbg.mjs`). No stepping or variable values are simulated.

| Language | Implemented in V3.6 (all `VERIFIED` by runner tests and/or browser E2E) |
| --- | --- |
| **C** | Conditional breakpoints (condition evaluated by GDB), temporary breakpoints, hardware watchpoints (write / read / access) with the watched expression reported, step into / over / out, locals, globals, arrays, pointers, structs, expressions, watches, signals (SIGSEGV / SIGABRT), pause a running program, continue, stop. Tests: `debug-v36.test.ts` (conditional, temporary, watchpoints, invalid input, cleanup), `debug.test.ts`, `debug-config.test.ts`; browser `e2e-v36-debug` checks 1–16, `e2e-v35-debug-legacy` 1–8. |
| **C++** | Everything above, plus STL pretty children for `std::string`, `std::vector`, nested vectors, `std::map`, `std::set`, `std::unique_ptr`; base classes (inheritance) and template fields listed as children; `_vptr` filtered out. Tests: `debug-v36.test.ts` "cpp: STL pretty children (string, vector, nested vector, map, set, unique_ptr), inheritance and templates"; `debug-v35.test.ts` (C++ locals/globals/arrays/pointers/references/vector/watches, multi-file, SIGSEGV/SIGABRT, pause); browser `e2e-v35-debug` 35/35. |
| **Python** | Conditional breakpoints (evaluated in the frame, condition errors reported), temporary breakpoints, step into / over / out, locals, globals, nested containers, expressions, watches, uncaught exception pause, pause, continue, stop, multiple simultaneous sessions (isolated containers). Tests: `debug-v36.test.ts` "python: conditional and temporary breakpoints, nested containers and condition errors"; `debug.test.ts`; browser `e2e-v35-debug-legacy` 9–15. |
| **Java** | **Pause limitation eliminated**: the JDI driver reads commands asynchronously from stdin and suspends the VM (`vm.suspend()` / `vm.resume()`), so Pause works on a running program and the session stays inspectable. Threads: the stopped event lists all threads; selecting another thread switches the stack to its frames. Watches and breakpoint conditions use a safe recursive-descent expression subset (literals, names, `this`, fields, static fields, array indexes and `.length`, arithmetic, comparisons, `&&`/`||`/`!`, ternary, string `+`); method calls are not supported and unsupported expressions show "Cannot evaluate". Values: boxed values unwrapped, arrays shown as `int[3] {1, 2, 3}`, objects as `Type{field=value, …}`. Tests: `debug-v36.test.ts` "java: watch expression subset and boxed/array/object display", "java: conditional and temporary breakpoints", "java: pause a running program, list and switch threads, continue and stop"; browser `e2e-v36-debug` checks 17–23, `e2e-v35-debug-legacy` 16–25. |
| **JavaScript** | Conditional breakpoints (`Debugger.setBreakpointByUrl` with `condition`), temporary breakpoints (removed after the first hit), step into / over / out, pause, locals / closure / global scopes, objects, arrays, watches, **async/await callers shown as async stack frames** (`Debugger.setAsyncCallStackDepth`), unhandled promise rejection pause with the error and non-zero exit, exception pause modes uncaught / all / none, continue, stop. Pause works inside a function loop; a tight synchronous top-level loop is ended with Stop (documented limitation). Tests: `debug-v36.test.ts` (conditional/temporary, async stack frames, unhandled rejection, pause/stop), `debug-v35.test.ts` (JS scopes, stepping, exceptions, nested require, inspector loopback-only, concurrent sessions); browser `e2e-v36-debug` checks 24–27, `e2e-v35-debug`. |
| **All** | Hardware watchpoints are rejected (HTTP 400) for languages without hardware watchpoint support (Python, Java, JavaScript); invalid breakpoint points and conditions are dropped before reaching the debugger; every session's container is removed on exit, stop, timeout or failure (`debug-v36.test.ts` "watchpoints are rejected for languages without hardware watchpoint support", "invalid points and conditions are dropped instead of reaching the debugger", "debug containers are cleaned up"). |

### 3.2 Stage C — Language intelligence (spec section 3)

- New session manager `runner/lsp.ts`: one separate, sandboxed, **read-only**, `--network=none`, non-root container per language-server session (768 MB memory, 1 GB for Java; 128 processes, 256 for Java; 64 MB tmpfs, 192 MB for Java; 50 MB output cap; hard lifetime 1800 s; JSON-RPC with `Content-Length` framing over container stdio; whitelisted methods only, unknown methods → 400; at most 2 concurrent sessions with LRU eviction; idle sessions stopped automatically).
- Servers installed in the `uncode-worker` image and detected in `/compilers`: **clangd 21.1.8** (C/C++), **pylsp 1.14.0** (python-lsp-server with jedi, pyflakes, pycodestyle, autopep8), **Eclipse JDT LS 1.64.0** (Java), **typescript-language-server 5.3.0** with TypeScript 5.9.3 (JavaScript).
- Editor integration (`web/app/lsp.ts`, `web/app/components/CodeEditor.tsx`, `web/app/editor/page.tsx`): Monaco providers for completion, hover, go to definition, find references, rename symbol, signature help, document outline, workspace symbol search, formatting, code actions (quick fix), plus diagnostics merged into the Problems panel and editor squiggles.
- Availability manager: the **Code intelligence** bar shows the active server's name, version and state; when no server applies (e.g. `.txt`) or a server is unavailable, the intelligence actions are disabled with an explicit reason; capabilities a server does not advertise are listed as "Not supported by this server" (for example `pylsp` does not advertise workspace symbols — the action is disabled with that reason: browser check "Python: Workspace symbols is disabled with an explicit reason for pylsp").
- Tests: `lsp.test.ts` (8): real sessions for C, C++ (clangd), Python (pylsp), JavaScript (TypeScript LS), Java (JDT LS, including a package); validation/whitelist/error paths; session cap + LRU + idle stop; container sandbox flags. Browser `e2e-v36-lsp` 38/38: Python hover/completion/definition/references/rename/format/signature help/outline/diagnostics; C diagnostics/quick fix/hover/signature help/format/workspace symbols/outline; JavaScript definition/hover/completion/outline/workspace symbols/diagnostics/format; Java diagnostics/definition/outline; `.txt` disables everything with a reason.

### 3.3 Stage D — Editor and project management (spec sections 4 and 6)

- **Editor settings**: folding, bracket matching, auto indent, editor theme (auto / vs / vs-dark / hc-black / hc-light), font size, tab size, minimap, word wrap, auto save — each wired to real Monaco options (browser checks verify folding decorations, bracket-match highlight and auto-indent behaviour, not just checkbox state).
- **Layouts**: Default (explorer + editor + panel), Focus (editor only) and **Split** (two editors side by side); the secondary pane offers the other project files; edits in the secondary pane write only to that file; returning to Default removes the secondary pane.
- **File history**: saved versions of each file listed newest first, preview any version, restore a version to the editor and the saved project.
- **Move files and folders**: a Move control (with an error when moving onto an existing file or into the same folder), plus **drag-and-drop** of files and folders onto folders or the project root; moves survive a full reload.
- **Project settings**: per-project compiler options (C/C++: standard, optimisation, warnings; Java: warnings) and debugger settings (stop on entry, idle timeout, session limit), validated by the runner; stored settings reach the Compile/Run request (browser verified `-std=c11 -Wall -Wextra` produces the unused-parameter warning and `__STDC_VERSION__` prints 201112) and the debug page (stop on entry pauses at `main`).
- **Cross-project content search** on the dashboard: empty search reports an error, no matches says so, a hit in another project opens that project at the file and line.
- **Problem navigation**: F8 / Shift+F8 jump between compiler problems (wrapping) in the Problems panel.
- Tests: `stage-d.test.ts` (6), `web.test.ts` (15), `projects.test.ts` (8, incl. path validation and persistence); browser `e2e-v36-editor` 51/51, plus V3.5 editor suites `e2e-v35-editor` 31/31 and `e2e-v35-editor2` 28/28 re-run on the V3.6 build.

### 3.4 Stage E — Isolated project terminal subsystem (spec section 5)

- New separate subsystem `runner/shell.ts` + `runner/ptybroker.py` and a new page `/terminal` (distinct from the editor's interactive program console in `terminal.ts`, which is preserved).
- A real `bash` on a private PTY inside a throwaway Docker container: private writable **copy** of the saved project at `/w` (discarded at end, never written back), own process table, working directory and environment; `--network=none`, `--read-only` root, user `nobody`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, no Docker socket, no host files or credentials, no `sudo`.
- xterm.js UI: multiple tabs (up to 4 sessions, each its own container), live stdin/stdout/stderr streaming, exit status, forwarding of the terminal size to the container PTY (resize verified with `stty size`), Ctrl+C sends SIGINT to the foreground process and the shell survives, Ctrl+D / `exit` ends the session and the container is removed automatically, Clear, Stop.
- Limits (`SHELL_LIMITS`): 1 CPU, 512 MB memory, 64 processes, 10 MB file size, 64 MB `/tmp`, 1 MB output and 1 MB input per session (64 KB per input chunk), PTY 20–300 cols × 5–120 rows, idle timeout default 900 s (5–3600), maximum duration default 3600 s (10–3600), 4 concurrent sessions.
- The page and `SHELL_DOC` document **exactly** which commands exist in this environment (shells, coreutils, text tools, compilers/binutils, runtimes — grouped `SHELL_COMMANDS`), what is **not installed** (`make`, `git`, `pip3`, `zip`, `unzip`, `vim`, `nano`, `less`, `strace`, `sudo`, `ssh`, `htop`, `killall`, `file`), and that network tools (`curl`, `wget`) exist in the image but cannot connect because the container has no network interface. The page labels the terminal as an isolated project terminal inside Docker, not the host terminal.
- Tests: `shell.test.ts` (14): documentation matches the image; real bash on a PTY in a workspace copy; cwd/env persistence; stdout/stderr/exit code; stdin; resize; Ctrl+C; stop; idle and maximum duration; output limit; session cap and validation; isolation; private copy; concurrent sessions cleaned up. Browser `e2e-v36-terminal` 45/45.

### 3.5 Stage F — Compiler and runtime manager (spec section 7)

- `/compilers` shows the real worker image (id, creation time, size) and **17 verified checks**: 8 toolchains grouped by language (GCC, Clang; G++, Clang++; CPython; OpenJDK 21 and OpenJDK 25; Node.js), the 5 debuggers (GDB, bdb, JDI, Node inspector) and the 4 language servers.
- Every toolchain is **detected, version-checked and verified by compiling and running a real probe program** inside the `uncode-worker` image (e.g. `/usr/bin/gcc -std=c11 -O0 probe.c -o a.out -lm` then `./a.out`; `/usr/bin/clang++ -std=c++17 -O0 probe.cpp -o a.out`; JDK 25 probes its own `/usr/lib/jvm/java-25-openjdk-amd64/bin/javac` and `java`). Cards show Verified / Missing, version, binary paths, probe commands and probe output.
- **Re-check toolchains** re-runs detection and every real probe; while it runs the old report is hidden and the button is disabled; it produces a fresh timestamp and still verifies all 17 checks.
- Policy: host compilers are never used; UNCODE never installs or changes software automatically. A missing tool is reported with install instructions and the rebuild command (`docker build -t uncode-worker runner`) instead of being probed or installed (`toolchains.test.ts` "missing toolchains are reported with install instructions and never silently installed or probed").
- Tests: `toolchains.test.ts` (3): detection, real probes, truthful probe failures, missing-tool explanation. Browser `e2e-v36-compilers` 25/25.

### 3.6 Stage G — Security hardening and resource enforcement (spec section 8)

Full audit: [V3_6_SECURITY_AUDIT.md](V3_6_SECURITY_AUDIT.md) (14 sections: threat model, per-role isolation table, resource limits, CPU stress evidence, network/local exposure, authentication, filesystem/path validation/process hygiene, command construction/injection analysis, container escape exposure, web application security, vulnerability scanning, security test evidence map, known limitations, reproduction).

- Every container role (run, compile, debug, program console, project shell, language server) is created with `--rm --init --pull=never --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges --user=65534:65534 --memory=512m --memory-swap=512m --cpus=1 --ulimit fsize=10000000 --tmpfs /tmp:size=64m,exec` and per-role `--pids-limit`; never `--privileged`, no added capabilities, no published ports, no Docker socket, no host credentials or home directory mounted.
- `docker inspect` inside the tests proves the flags are actually applied (`sandbox.test.ts` run/debug flags, `lsp.test.ts` language-server flags, `shell.test.ts` isolation).
- **CPU resource enforcement proven with stress tests** (see section 8 of this report and section 4 of the audit): two tests in `sandbox.test.ts` — a 4-process × 1.5 CPU-s loop and a new 8-process × 1.0 CPU-s loop through the application (`--cpus=1`, CPU/wall ratio must be 0.75–1.35 and wall ≥ 6.8 s) plus an **uncapped control container** (`docker run --cpus=4`, ratio must be ≥ 2.0, wall ≤ 5.0 s and less than half the capped wall time).
- Process hygiene: orphan `uncode.role=*` containers and stale temp directories are swept on runner start (`server.ts sweepOrphans`), every container and temp dir is removed after every outcome, the shell workspace is a private copy.
- Web/path hygiene: body cap 400,000 bytes, path validation on both web and runner (`paths.ts`), Docker commands always via argument arrays (no host shell), account scrypt hashing + hashed session tokens + login rate limit (5 failures / 5 minutes).

---

## 4. Test totals

### 4.1 Runner suite — `cd runner && node --test --test-concurrency=1` (real Docker)

Final full-suite run on the final code — `v36g-final-tests4.log` (`cd runner && node --test --test-concurrency=1`):

```
ℹ tests 209
ℹ suites 0
ℹ pass 209
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 556391.6627
```

Test files (16 files, 209 tests; tests generated in loops: `debug.test.ts` builds 10 tests from a 5-language loop and has 12 standalone tests, `runner.test.ts` builds 36 + 5 + 4 tests from three tables and has 9 standalone tests):

| File | Tests | Area |
| --- | --- | --- |
| `runner.test.ts` | 54 (36 cases + 5 exit-code + 4 compile-only error + 9 standalone) | five-language compile / run / limits |
| `sandbox.test.ts` | 16 | container flags, network, read-only, capabilities, memory, pids, fsize, CPU quota stress + uncapped control, cleanup, isolation |
| `debug.test.ts` | 22 (10 generated + 12 standalone) | breakpoint, recursion, watch, step out, exit + two sessions separate for all 5 languages; unknown languages; C/Python/Java stepping, pause, exceptions |
| `debug-config.test.ts` | 7 | debugger settings/compiler options validation, stop on entry for C/C++/Python/Java/JS, idle timeout + maximum duration |
| `debug-v35.test.ts` | 11 | C++ GDB features, multi-file, signals, pause; JS scopes, stepping, exceptions, pause, nested require, inspector loopback-only; mixed concurrent sessions |
| `debug-v36.test.ts` | 15 | C conditional/temporary/watchpoints; C++ STL/inheritance/templates; Python conditional/temporary/nested; Java watch subset + display, conditional/temporary, pause + threads; JS conditional/temporary, async stack frames, unhandled rejection, pause/stop; watchpoint rejection; invalid input; cleanup |
| `lsp.test.ts` | 8 | real clangd (C, C++), pylsp, TypeScript LS, JDT LS sessions; validation/whitelist; LRU cap and idle stop; sandbox flags |
| `projects.test.ts` | 8 | templates for 5 languages, templates compile+run, validation, nested files, path escape, open/rename/delete/search/recency, 200-project cap, persistence |
| `recovery.test.ts` | 2 | orphan container sweep on restart, stale temp dir sweep |
| `server.test.ts` | 10 | HTTP API, validation, body size, queue overflow, concurrency cap, debug/terminal/shell/LSP/projects/accounts over HTTP |
| `shell.test.ts` | 14 | project shell terminal subsystem (see 3.4) |
| `stage-d.test.ts` | 6 | Stage D project/editor features |
| `store.test.ts` | 6 | accounts, sessions, projects store |
| `terminal.test.ts` | 12 | interactive program console |
| `toolchains.test.ts` | 3 | compiler manager detection, real probes, truthful failures, missing tools |
| `web.test.ts` | 15 | web-side validation, path corpus, editor logic |

V3.5 baseline had 150 tests (debug-v35 11, debug 22, projects 8, recovery 2, runner 54, sandbox 15, server 9, store 6, terminal 12, web 11). All 150 are retained; a few assertions that encoded V3.5 limitations (Java pause, Java watch expressions, raw `std::vector` children) were updated to assert the new V3.6 behaviour, not removed. V3.6 adds 59 tests (150 → 209): six new test files with 53 tests (`debug-config` 7, `debug-v36` 15, `lsp` 8, `shell` 14, `stage-d` 6, `toolchains` 3) and 6 tests in existing files (`sandbox` 15 → 16: 8-process CPU stress loop with uncapped control container; `server` 9 → 10: language-server endpoints over HTTP; `web` 11 → 15: compiler-option mirror, `moveEntry`, editor settings, `validJump`). The JavaScript `output_limit` case in `runner.test.ts` was changed to a synchronous-write flood after the final run exposed a V8 heap-OOM race — see section 11.

### 4.2 Browser end-to-end — 339 checks, 339 passed

Headless Google Chrome over CDP (`127.0.0.1:9333`) against the production build (`next start -H 127.0.0.1` on `127.0.0.1:3000` + runner on `127.0.0.1:4000` with a fresh DB). Each suite `.out` file starts with the harness banner and ends with `N/N passed`.

| Suite | Checks | Result | Evidence (in `%TEMP%\uncode-e2e`) |
| --- | --- | --- | --- |
| `e2e-v36-compilers.mjs` | 25 | 25 / 25 | `e2e-v36-compilers.out/.json`, screenshot `v36-07-compilers.png` |
| `e2e-v36-editor.mjs` | 51 | 51 / 51 | `e2e-v36-editor.final.out`, `.json`, screenshots `v36-05-*.png` |
| `e2e-v36-terminal.mjs` | 45 | 45 / 45 | `e2e-v36-terminal.final.out`, `.json`, `v36-06-terminal.png` |
| `e2e-v36-lsp.mjs` | 38 | 38 / 38 | `e2e-v36-lsp.final.out`, `.json`, screenshots `v36-lsp-*.png` |
| `e2e-v36-debug.mjs` | 28 | 28 / 28 | `e2e-v36-debug.final2.out`, `.json`, `v36-01..04` screenshots |
| **V3.6 subtotal** | **187** | **187 / 187** | |
| `e2e-v35-dashboard.mjs` | 16 | 16 / 16 | `e2e-v35-dashboard.final.out`, `.json` |
| `e2e-v35-editor.mjs` | 31 | 31 / 31 | `e2e-v35-editor.final.out`, `.json` |
| `e2e-v35-editor2.mjs` | 28 | 28 / 28 | `e2e-v35-editor2.final.out`, `.json` |
| `e2e-v35-terminal.mjs` | 16 | 16 / 16 | `e2e-v35-terminal.final.out`, `.json` |
| `e2e-v35-debug.mjs` | 35 | 35 / 35 | `e2e-v35-debug.final3.out`, `.json` |
| `e2e-v35-debug-legacy.mjs` | 26 | 26 / 26 | `e2e-v35-debug-legacy.final.out`, `.json` |
| **V3.5 subtotal** | **152** | **152 / 152** | |
| **Total** | **339** | **339 / 339** | |

The V3.5 suites were re-run unmodified in scope on the V3.6 production build and still pass (V3.5 functionality preserved). The V3.6 suites were all run once on the final build after the last application fix (`jsdbg.mjs`, section 11); the rerun files (`*.rerun.out`) confirm reproducibility.

---

## 5. Browser test results — what each V3.6 suite covered

- **Compilers (25)**: summary "17 of 17 checks verified in worker image uncode-worker"; real image card (image ID, build date, size 2.77 GB); five language groups in order C, C++, Python, Java, JavaScript; eight toolchain cards each with Verified badge, non-empty version, binary path, real compile+run probe commands and output; GCC vs Clang and G++ vs Clang++ show distinct versions; OpenJDK 21 vs 25 distinct versions and paths; Clang++ and JDK 25 probe their own binaries; 8 verified compilers + 5 debuggers + 4 language servers listed; **Re-check** shows progress, disables the button, produces a fresh timestamp and still verifies all 17 checks; no console errors.
- **Editor and projects (51)**: settings bar; folding on/off checked against Monaco decorations; bracket-match highlight on/off; auto indent on/off checked by actually pressing Enter; theme hc-black and vs applied; Focus layout; Split layout with secondary file; secondary-pane edits write only to the secondary file; Default layout removes it; file history lists versions newest-first, previews the oldest, restores it to editor and saved project; Move control (into folder, back, disabled for same folder, error onto existing file, empty folder move, persisted tree); drag-and-drop moves of a file to root, a file onto a folder, a folder, a nested folder; moved tree survives reload; project compiler options (default GCC standard, `-std=c11 -Wall -Wextra` warning, `__STDC_VERSION__` 201112), invalid settings rejected, save + persist after reload; debugger settings strip on `/debug` and stop-on-entry pauses at `main`; content search (empty → error, no matches says so, finds marker in two projects, hit opens project/file/line); Problems panel lists compiler errors; F8 / Shift+F8 navigate problems; no console errors.
- **Terminal (45)**: nav marks Terminal active; page labels it as an isolated project terminal inside Docker, not the host terminal; project preselect; documentation lists available commands (bash/sh, compilers/runtimes), NOT-available commands and network-blocked tools, and user/network/filesystem isolation; Start opens a tab "Terminal 1" with status bar Running, cwd `/w`, pid, PTY size; xterm.js viewport; exactly one shell container and counter 1 / 4; typing runs bash; cwd and exported env persist; interactive stdin; PTY size matches status bar and follows browser resize (`stty size`); Clear and terminal keeps working; Ctrl+C interrupts foreground command and shell survives; second tab is a second independent container (2 / 4); tabs keep own scrollback/cwd/env; Stop ends with user-stop reason and exit code, tab marked exited, only that container removed; close buttons per tab; container has only loopback, no docker socket, no sudo; curl fails and rootfs is read-only; `exit` ends bash with exit code in UI and removes the container; closing all tabs returns to empty state; terminal gets a private copy (edits don't modify the saved project); all shell containers cleaned up; no console errors.
- **Language intelligence (38)**: Python pylsp — hover, Ctrl+Space completion + accept, definition (opens `util.py`), references list + click opens file, rename symbol (both files), format (autopep8), signature help, outline, workspace symbols disabled with reason for pylsp, undefined-name diagnostic in Problems cleared after fix. C clangd — missing-semicolon diagnostic, Quick fix applies "insert ;" and clears the error, hover, signature help, clang-format, workspace symbol search returning a symbol from `util.c` + click opens it, outline. JavaScript TypeScript LS — reported version, go to definition jumps directly to `greet`, hover, completion, outline, workspace symbol search, syntax-error diagnostics, formatting. Java JDT LS — type mismatch + syntax error diagnostics, definition to `answer()`, outline (`Main`, `answer()`, `main(String[])`). `.txt` — no language-server state, all actions disabled with a reason. No console errors.
- **Debugger (28)**: C conditional breakpoint (condition editor, "if i == 3" badge, gutter mark, stops only at i == 3, exits 0, container removed); C temporary breakpoint ("once" mark, stops on first hit, removed after hit, runs to exit 0, container removed); C hardware watchpoint from the Watchpoints panel (arms at breakpoint, stops after `x = 10` written with reason "watchpoint on x", Continue runs to exit 0 with no extra stop, container removed); Java — Pause button targets JDI `vm.suspend`, GDB-only watchpoints hidden, Pause suspends a running program with reason "paused", Threads panel lists main and worker with the paused thread current, watches evaluated on the suspended main thread, inspecting another thread switches the stack to `worker()`, non-evaluable watch reports "Cannot evaluate", Stop terminates the suspended JVM and removes the container; JavaScript — breakpoint in an awaited async function stops with locals, awaiting caller shown as async stack frame labelled `await`, Continue runs to exit 0 with stdout, container removed; no console errors.
- **V3.5 suites (152)** re-verified on the V3.6 build: dashboard 16 (templates, create, recency, search, rename, delete, reload persistence, open), editor 31, editor phase-7 28, interactive program console 16, C++/JS debugger 35, C/Python/Java debugger 26.

---

## 6. Debugger verification results

| Language | Debugger / interface | Conditional & temporary breakpoints | Watchpoints / watches | Stepping | Inspection | Concurrency / threads | Exceptions / signals | Pause / stop | Verified by |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **C** | GDB 17.1 MI (`gdbdrv.py`) | Yes (`debug-v36` tests; browser 1–10) | HW write/read/access; watches | into / over / out | locals, globals, arrays, pointers, structs, expressions | 2 sessions separate | SIGSEGV / SIGABRT stops | pause, continue, stop | `debug-v36`, `debug`, `debug-config`, `debug-v35`; browser `e2e-v36-debug` 1–16, `e2e-v35-debug-legacy` 1–8 |
| **C++** | GDB 17.1 MI | Same as C (shared driver) | HW watchpoints; watches | into / over / out (out stops at call site) | STL children (string, vector, nested vector, map, set, unique_ptr), inheritance base classes, template fields, classes, references, globals | mixed concurrent sessions | SIGSEGV / SIGABRT with failing watch | pause in loop, continue to breakpoint, stop cleans up | `debug-v36` STL test, `debug-v35` (11), `debug-config`; browser `e2e-v35-debug` 35/35 |
| **Python** | standard-library `bdb` tracer (`pydbg.py`, Python 3.14.4) | Yes (`debug-v36` python test incl. condition errors) | watches (expressions), nested containers | into / over / out | locals, globals, lists/dicts/nested, expressions | 2 sessions separate | uncaught exception pauses with failing frame | pause, continue, stop | `debug-v36`, `debug`, `debug-config`; browser `e2e-v35-debug-legacy` 9–15 |
| **Java** | JDI (`JavaDbg.java`, OpenJDK 21.0.13.1) | Yes (`debug-v36` java conditional/temporary test) | safe expression subset; unsupported → "Cannot evaluate"; boxed unwrapped, arrays `int[3] {1, 2, 3}`, objects `Type{field=value}` | into / over / out | locals, `this`, static & instance fields, arrays, objects, threads list + frame switch | 2 sessions separate; threads listed, select another thread's frames | exceptions (uncaught/all/none via page); runtime error stop | **pause while running** (`vm.suspend`), continue, stop | `debug-v36` (3 java tests), `debug`, `debug-config`; browser `e2e-v36-debug` 17–23, `e2e-v35-debug-legacy` 16–25 |
| **JavaScript** | Node.js Inspector Protocol / V8 (`jsdbg.mjs`, Node 22.22.1) | Yes (`debug-v36` js conditional/temporary test) | watches; objects, arrays, closure/global scopes | into / over / out | locals, scopes, objects, arrays, async/await caller frames (`async` + label `await`) | 2 sessions separate; mixed C++/JS/Python | uncaught / all / none; unhandled rejection pauses with error and exits non-zero | pause inside function loop; stop ends tight top-level loop; continue → exit | `debug-v36` (4 js tests), `debug-v35` (6 js tests), `debug`, `debug-config`; browser `e2e-v36-debug` 24–27, `e2e-v35-debug` |

Honest debugger limitations (also shown in the UI and README):

- Java debug requires the entry file to be named after its public class (`Main.java`), default package only; watch/condition expressions support a safe subset and **no method calls** (`new`, casts, method invocation show "Cannot evaluate"); arrays and objects are displayed as length/type in the watch list and expanded as children in the Variables panel.
- C / C++ `step out` (GDB `finish`) stops at the call site; one more `step over` completes the assignment. C / C++ debug builds always use `-g -O0`; an optimisation level set on the project applies to normal builds, not to debug sessions, and `<optimized out>` values in optimised code are not inspected.
- JavaScript: `Debugger.pause` interrupts at function calls and loop back-edges, so it cannot break a tight synchronous top-level loop — use Stop or the session timeout. Only plain `.js` is accepted (no source maps / transpiled code). The Node inspector listens on `127.0.0.1:9229` inside the network-isolated container only; the port is never published.
- Watchpoints are hardware watchpoints and exist for C / C++ only; other languages reject them (HTTP 400, the UI hides the Watchpoints panel).

---

## 7. Compiler, runtime, debugger and language-server versions (inside `uncode-worker`)

Verified by the compiler manager probes and the runner tests (`/compilers` → 17 of 17 verified; log evidence `e2e-v36-compilers.json`, `v36f-server-test.log`, `v36g-sandbox.log`).

| Tool | Version | Path in container |
| --- | --- | --- |
| GCC | `gcc (Ubuntu 15.2.0-16ubuntu1) 15.2.0` | `/usr/bin/gcc` |
| G++ | `g++ (Ubuntu 15.2.0-16ubuntu1) 15.2.0` | `/usr/bin/g++` |
| Clang | `Ubuntu clang version 21.1.8 (6ubuntu1)` | `/usr/bin/clang` |
| Clang++ | `Ubuntu clang version 21.1.8 (6ubuntu1)` | `/usr/bin/clang++` |
| Python | `Python 3.14.4` | `/usr/bin/python3` |
| OpenJDK 21 (default) | `javac 21.0.13.1` / `java 21.0.13.1` | `/opt/java/openjdk/bin/javac`, `/opt/java/openjdk/bin/java` |
| OpenJDK 25 | `javac 25.0.5.1` / `java 25.0.5.1` | `/usr/lib/jvm/java-25-openjdk-amd64/bin/javac`, `…/bin/java` |
| Node.js | `v22.22.1` | `/usr/bin/node` |
| GDB | GNU gdb 17.1 (`gdb 17.1-2ubuntu1`) | `/usr/bin/gdb` |
| clangd | `Ubuntu clangd version 21.1.8 (6ubuntu1) linux+grpc x86_64-pc-linux-gnu` | `/usr/bin/clangd` |
| pylsp (python-lsp-server) | `1.14.0` with jedi, pyflakes, pycodestyle, autopep8 | `/usr/bin/pylsp` |
| Eclipse JDT LS | `1.64.0` (server reports `1.64.0-SNAPSHOT`) | `/opt/jdtls` |
| TypeScript | `5.9.3` (`tsc`) | global npm (`/usr/local/...`) |
| typescript-language-server | `5.3.0` | `/usr/local/bin/typescript-language-server` |
| bdb tracer | Python standard library `bdb` (3.14.4) | used by `pydbg.py` |
| JDI | OpenJDK 21 `jdk.jdi` | used by `JavaDbg.java` (precompiled to `/opt/dbg`) |
| Node inspector / V8 | Node 22.22.1 Inspector Protocol | driven by `jsdbg.mjs` on container loopback |

Host: Windows 10.0.26300 (Git Bash), Node.js v24.20.0, npm 11.19.0, Docker 29.9.2 (Docker Desktop), 28 logical CPUs. No compilers or language servers are installed or used on the host. Web: Next.js 16.5.3, React 19.3.1, Tailwind CSS 4.3.5, monaco-editor 0.53.0, @monaco-editor/react 4.7.0, @xterm/xterm 6.0.0, @xterm/addon-fit 0.11.0, TypeScript 5.9.3 (dev).

### Docker image information

| Item | Value |
| --- | --- |
| Image / tag | `uncode-worker:latest` (also `uncode-worker`), also tagged as repo digest `uncode-worker@sha256:c7b43450…` |
| Image ID | `sha256:c7b43450bd0448a151542d67816714dd4d90ec7f2d24764f9fcdb8bd8431105d` |
| Created | `2026-12-28T08:42:32.976840255Z` |
| Size | 2,768,535,886 bytes (2.77 GB) |
| Platform | `linux/amd64` |
| Base | `eclipse-temurin:21-jdk` (Ubuntu 26.04, "resolute") |
| Build context | `uncode/runner` (`Dockerfile`, `JavaDbg.java`, `gdbdrv.py`, `pydbg.py`, `ptybroker.py`; `jsdbg.mjs` is copied from the host runner directory into each debug workspace at session start, so driver fixes do not need an image rebuild) |
| Added in V3.6 | `clang`, `clangd`, `openjdk-25-jdk-headless`, `python3-pylsp`, `python3-jedi`, `python3-pyflakes`, `python3-pycodestyle`, `python3-autopep8`, `npm`, `ca-certificates`, `curl`; `npm install -g typescript@5.9.3 typescript-language-server@5.3.0`; Eclipse JDT LS 1.64.0 tarball into `/opt/jdtls` |
| Rebuild | `cd uncode/runner && docker build -t uncode-worker .` (also `npm run image`) |
| Stale tags present but unused | `uncode-worker:local` (`sha256:b2c61f897719…`, 1.02 GB, 2 days old), plus unrelated `uncode-lang-*` / `uncode-runner:local` images — not created or used by V3.6 |

---

## 8. Security audit results

See [V3_6_SECURITY_AUDIT.md](V3_6_SECURITY_AUDIT.md). Summary:

- **Isolation**: every role runs in a throwaway, read-only-rootfs, `--network=none`, `--cap-drop=ALL`, `no-new-privileges`, non-root (65534) container with `--cpus=1`, 512 MB (768 MB / 1 GB Java for LSP), 64/128/256 pids, 10 MB fsize, 64 MB `/tmp`, no Docker socket, no published ports, no host credentials. Verified with `docker inspect` and from inside the container (`/proc/self/status`, cgroup files).
- **CPU resource enforcement — stress evidence** (host: 28 logical CPUs; workload: N Python `multiprocessing` processes each spinning for the target CPU time):

| Run | Processes × CPU-s | CPU-seconds (sum) | Wall seconds | CPU / wall ratio |
| --- | --- | --- | --- | --- |
| **Capped — application `--cpus=1`** | 4 × 1.5 s | 6.00 | **6.07** | **0.99** |
| **Capped — application `--cpus=1`** | 8 × 1.0 s | 8.00 | **8.15** | **0.98** |
| Control — direct `docker run --cpus=4` | 4 × 1.5 s | 6.00 | 1.61 (total incl. start 2.24) | 3.74 |
| Control — direct `docker run --cpus=4` | 8 × 1.0 s | 8.00 | 2.12 (total 2.78) | 3.78 |
| Control — direct `docker run --cpus=4` | 8 × 1.5 s | 12.00 | 3.09 (total 3.71) | 3.89 |

  Capped containers are serialised onto one core (ratio 0.98–0.99); the identical uncapped workload uses ~4 cores (ratio 3.74–3.89) and finishes 3.8–4.0× sooner in wall time. Both are locked in by automated tests in `sandbox.test.ts` (passed 7.32 s and 11.97 s in the isolated run; 16/16 tests 59.8 s, `v36g-sandbox.log`).
- **Network / local exposure**: no network inside containers; runner and web bind `127.0.0.1` only; no WebSocket surface; no published ports; debugger and language-server protocols are driven over container stdio.
- **Auth**: optional local account with scrypt-hashed passwords (per-user salt, timing-safe compare), 256-bit session tokens stored hashed, 7-day expiry, login rate limit 5 failures / 5 min. Local execution endpoints (`/run`, `/compile`, `/debug/*`, `/term/*`, `/shell/*`, `/lsp/*`, `/projects/*`, `/compilers`) are **unauthenticated** — acceptable only for a local single-user tool.
- **Injection**: Docker commands always invoked with argument arrays on the host; user code never placed on a host command line; paths validated by the same `paths.ts` policy on web and runner; project shell text goes only to the container PTY.
- **Audit verdict**: UNCODE is a local, single-user tool and is **not** advertised as safe for public multi-user hosting until authentication, authorisation, transport security, a CSP and an independent penetration test exist (see section 12).

### Vulnerability scan results

| Check | Command | Result | Status |
| --- | --- | --- | --- |
| npm production dependencies (web) | `cd web && npm audit --omit=dev` | `found 0 vulnerabilities`, exit 0 | `VERIFIED` (0 known advisories at time of run) |
| Runner dependencies | `runner/package.json` | no `dependencies` (Node 24 native TypeScript) | `VERIFIED` (nothing to audit) |
| Image CVE scan (Trivy) | `which trivy` | Trivy is not installed on this host | `BLOCKED` — not run |
| Image CVE scan (Docker Scout) | `docker scout quickview uncode-worker:latest` (Scout v1.27.0) | exit 1: `Log in with your Docker ID or email address to use docker scout.` | `BLOCKED` — needs Docker Hub login |

**The image vulnerability scan is NOT complete and the image is NOT claimed to be clean.** To unblock: install Trivy (e.g. `winget install AquaSecurity.Trivy`, which is a system-software install and needs the user's permission — not done) and run `trivy image uncode-worker:latest`, or run `docker login` with a Docker ID and `docker scout cves uncode-worker:latest`.

---

## 9. Stage H — Performance measurements (recorded 2026-12-28)

Harness: `%TEMP%\uncode-e2e\v36-bench.mjs` → `v36-bench.out` / `v36-bench.json` (60 measurements). It imports the real runner modules (`runner.ts`, `debug.ts`, `lsp.ts`, `shell.ts`, `projects.ts`) against the real `uncode-worker` image (warm image), spawns the real runner HTTP server (port 4517) and the real production web server (port 3117), and uses real programs, real compilers, real debuggers and real language servers. Peak RSS of the benchmark process (same modules the runner server uses): **73 MB**. Nothing below is invented or extrapolated.

| Group | Measurement | Result | Detail |
| --- | --- | --- | --- |
| Startup | Runner HTTP `/health` (fresh SQLite DB) | 1823 ms | `node server.ts` spawn → first `/health` 200 |
| Startup | Web production server `/` | 3333 ms | `next start -H 127.0.0.1 -p 3117` spawn → `/` 200 |
| Startup | Web production `/compilers` (after `/`) | 20 ms | second route 200 |
| Run | C hello world #1 / #2 | 915 / 1136 ms | compile + execute + cleanup, exit 0 |
| Run | C++ hello world #1 / #2 | 1304 / 1147 ms | exit 0 |
| Run | Python hello world #1 / #2 | 1083 / 1004 ms | exit 0 |
| Run | Java hello world #1 / #2 | 863 / 1137 ms | exit 0 |
| Run | JavaScript hello world #1 / #2 | 1244 / 1035 ms | exit 0 |
| Compile | C / C++ / Python / Java / JavaScript compile only | 1383 / 1695 / 899 / 1955 / 991 ms | `compileOnly: true`, status success |
| Large project | C 20 files (18 `.c` + 2 `.h`, 98 KB) compile + run | 1150 ms | success, stdout `43920` |
| Projects | create template / save 20 files / open 20 files / list | 19 / 320 / 7 / 2 ms | save accepts ~96 KB of file content; open returns 20 files |
| Debug | C: start → first breakpoint stop · step median · continue → exit | 910 ms · 16 ms (15, 31, 16) · 30 ms | GDB, pause at `main.c:5` |
| Debug | C++: start → first stop · step median · continue → exit | 1385 ms · 15 ms (15, 15, 16) · 30 ms | GDB, `main.cpp:5` |
| Debug | Python: start → first stop · step median · continue → exit | 1061 ms · 17 ms (145, 16, 17) · 22 ms | bdb, `main.py:3` |
| Debug | Java: start → first stop · step median · continue → exit | 2975 ms · 16 ms (46, 15, 16) · 355 ms | JDI, `Main.java:5` |
| Debug | JavaScript: start → first stop · step median · continue → exit | 1076 ms · 108 ms (110, 108, 76) · 76 ms | Node inspector, `main.js:3` |
| Language server | C clangd: start · first hover · stop | 575 · 87 · 150 ms | `Ubuntu clangd version 21.1.8` |
| Language server | Python pylsp: start · first hover · stop | 909 · 702 · 209 ms | `1.14.0` |
| Language server | Java Eclipse JDT LS: start · first hover · stop | 9039 · 4310 · 986 ms | `1.64.0-SNAPSHOT` (JVM server) |
| Language server | JavaScript typescript-language-server: start · first hover · stop | 1950 · 3474 · 179 ms | `5.3.0` |
| Project shell | session start · command round-trip · gcc 20 files + run in shell · stop + cleanup | 177 · 30 · 1524 · 498 ms | bash PTY container; `echo bench_ok`; `/tmp/bench_app` prints `43920` |
| Concurrency | 8 parallel Python runs (`run()`, 8 containers) | 8453 ms wall, 8/8 success | individual: 3725, 3877, 3030, 3422, 3082, 2843, 2951, 2648 ms (each container capped at 1 CPU; the HTTP `/run` queue cap is 4 concurrent) |
| Recovery | infinite loop → timeout | 11619 ms | status `timeout`, exit 137 (10 s limit + grace + container start) |
| Recovery | normal Python job after timeout | 2051 ms | status success |
| Recovery | 700 MB allocation → memory limit | 2301 ms | status `memory_limit`, exit 137 |
| Recovery | normal Python job after memory kill | 1729 ms | status success |
| Memory | peak benchmark-process RSS | 73 MB | Node 24 with the runner modules loaded |

How to read these numbers: each figure is one observed wall time from this single recorded run on this machine (28 logical CPUs, warm image, Docker Desktop on Windows); there is no averaging beyond the debug step median (3 steps). Numbers from the earlier benchmark iterations differed by up to ~30 % (e.g. C hello 915–1042 ms, 8 parallel runs 4783–8453 ms), so treat them as orders of magnitude, not guarantees.

Reference points from V3.5 (same machine, 2026-12-27, different methodology — listed for context only, **no improvement is claimed where the measurement differs**): full suite 313.6 s for 150 tests; typical successful run C 1.36 s · C++ 2.76 s · Python 1.30 s · Java 2.31 s · JS 1.52 s; debug breakpoint → program exit C 0.91 s · C++ 1.17 s · Python 1.06 s · Java 3.17 s · JS 1.33 s; web production build compiled 6.7 s + TypeScript 2.1 s, 6 routes. V3.6: full suite 556.4 s for 209 tests on the final code (the four full runs on this machine ranged 556–708 s depending on Docker load; 59 net new tests — 53 of them in six new files: debug-config 7, debug-v36 15, lsp 8, shell 14, stage-d 6, toolchains 3 — including the 9–13 s Java language-server start and the ~60 s sandbox and server files); web build compiled 8.7 s + TypeScript 7.1 s, 8 static pages (2 new routes `/terminal`, plus dashboard/editor growth).

---

## 10. Stage H — Test and verification commands (actual output)

Runner suite (real Docker, 16 files, 209 tests):

```
cd uncode/runner && node --test --test-concurrency=1
✔ project name, language detection and recency formatting (72.7609ms)
✔ saved/draft comparison helpers detect edits, deletions and folder changes (1.2463ms)
✔ web COMPILE_OPTIONS mirrors the runner compiler option whitelist (6.844ms)
✔ moveEntry moves files and folders and rejects unsafe or colliding moves (4.9195ms)
✔ editor settings: new defaults, theme resolution and saved settings (1.6054ms)
✔ validJump accepts only well-formed jump targets for the current project (1.0396ms)
ℹ tests 209
ℹ suites 0
ℹ pass 209
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 556391.6627
```

Isolated security file (includes both CPU stress tests) — `v36g-sandbox.log`:

```
cd uncode/runner && node --test --test-concurrency=1 sandbox.test.ts
ℹ tests 16
ℹ pass 16
ℹ fail 0
ℹ duration_ms 59770.7963
```

HTTP endpoint file — `v36f-server-test.log`:

```
ℹ tests 10
ℹ pass 10
ℹ fail 0
ℹ duration_ms 53970.1711
```

Production build — `v36f-web-build.log`:

```
✓ Compiled successfully in 8.7s
  Running TypeScript ...
  Finished TypeScript in 7.1s ...
✓ Generating static pages using 9 workers (8/8) in 953ms
Route (app)
┌ ○ /
├ ○ /_not-found
├ ○ /compilers
├ ○ /debug
├ ○ /editor
├ ○ /terminal
└ ○ /workspace
```

Browser suites (production build on 127.0.0.1:3000, runner on 127.0.0.1:4000 with a fresh DB, Chrome CDP 127.0.0.1:9333):

```
cd %TEMP%\uncode-e2e
node e2e-v36-compilers.mjs        # 25/25 passed
node e2e-v36-editor.mjs           # 51/51 passed
node e2e-v36-terminal.mjs         # 45/45 passed
node e2e-v36-lsp.mjs              # 38/38 passed
node e2e-v36-debug.mjs            # 28/28 passed
node e2e-v35-dashboard.mjs        # 16/16 passed
node e2e-v35-editor.mjs           # 31/31 passed
node e2e-v35-editor2.mjs          # 28/28 passed
node e2e-v35-terminal.mjs         # 16/16 passed
node e2e-v35-debug.mjs            # 35/35 passed
node e2e-v35-debug-legacy.mjs     # 26/26 passed
```

Benchmarks and CPU stress:

```
cd %TEMP%\uncode-e2e && node v36-bench.mjs            # BENCH_DONE 60 measurements
cd %TEMP%\uncode-e2e && node v36-cpu-stress.mjs both  # capped vs uncapped control (section 8)
cd uncode/web && npm audit --omit=dev                  # found 0 vulnerabilities
docker scout quickview uncode-worker:latest            # exit 1: login required (BLOCKED)
```

---

## 11. Failed tests, defects found and fixed (Stage I and earlier stages)

**Final state (on the final full-suite run, run 4): 0 failed tests, 0 failed browser checks, 0 skipped.** No test was silently skipped or removed. Problems found and what was done:

1. **JavaScript debugger never emitted `exit` after Continue (real regression, fixed).** Found during Stage H by the browser suites (`e2e-v36-debug` waitClosed timeout after Continue in an async program; `e2e-v35-debug` waitClosed timeout after Continue in the step program) and reproduced at the API level and in the runner test `debug.test.ts` → `javascript: step into, step over and step out with call stack` (timed out waiting for the exit event although stdout had printed). Root cause: `jsdbg.mjs` shared one `finished` flag between `finish()` (called when the V8 execution context is destroyed; it closes the inspector WebSocket so Node can exit) and `finishSession()` (reports the `exit` event); once `finish()` ran, `finishSession()` returned early and the session hung until the idle timeout or Stop. This was introduced by the earlier pipe-drain fix that added a 150 ms fallback. Fix: separate `detached` (inspector already closed) and `sessionEnded` (exit event already emitted) flags. Verified: API repro now reports `exit code=0` (continue to exit in 58 ms), `e2e-v36-debug` 28/28, `e2e-v35-debug` 35/35, and the final full runner suite (including the previously failing JS stepping test).
2. **JavaScript driver: program's last stderr lines could be lost when a grandchild kept the pipes open (fixed earlier in V3.6).** `jsdbg.mjs` now waits for stdio `close` and falls back to reporting exit after 150 ms when only a grandchild holds the pipes — the change that triggered defect 1, which is now fixed properly.
3. **Compiler manager: G++ probe used the wrong binary key (fixed earlier in V3.6).** `toolchains.ts` looked up `b['g++']` correctly for the probe; verified by `toolchains.test.ts` and the browser compilers suite (G++ and Clang++ each probe their own binary).
4. **Shell terminal tests: race conditions in the test harness around prompt/exit markers (fixed in V3.6).** `shell.test.ts` waits for the prompt marker instead of fixed sleeps; all 14 tests pass in the final suite.
5. **V3.6 test updates for removed V3.5 limitations.** `debug.test.ts` (Java watch expressions), `debug-v35.test.ts` (`std::vector` children) and the legacy browser checks that asserted V3.5 limitation notices were updated to assert the new behaviour (Java pause works, Java watch subset, STL children) — no test was deleted. `sandbox.test.ts` gained the 8-process CPU stress test with an uncapped control container.
6. **First final full-suite run: 209 tests, 200 pass, 9 fail — none was an application regression; both causes were diagnosed and fixed.**
   - **8 LSP tests failed only on their cleanup assertion** (`Timed out waiting for containers/dirs cleanup (containers=none dirs=uncode-lsp-51gMG9)` at `lsp.test.ts:44`); every language-server assertion in all 8 tests passed. A stale temp directory `uncode-lsp-51gMG9` — left in `%TEMP%` by an earlier runner process killed without cleanup — was still present, and `waitGone()` requires that no `uncode-lsp-*` directory exists. Verified that current cleanup is not leaking: a fresh Java LSP session (start → hover → stop) removed its own directory and its container (`containers: ""`). Removed the stale directory and re-ran `lsp.test.ts`: **8 / 8 pass** in 70.8 s (`v36g-rerun-lsp.log`). In normal use, directories left by a crashed runner are swept on the next runner start once they are older than 1 hour (`server.ts sweepOrphans`, covered by `recovery.test.ts`).
   - **`javascript #35 output_limit` returned `runtime_error`** (7843.8 ms: V8 `FATAL ERROR: Reached heap limit`, 126.7 MB heap, only 220,371 output bytes streamed) instead of `output_limit`. Root cause: `while(true) console.log("xxx…")` — Node buffers stdout asynchronously when the container's stdout pipe backs up, so a non-yielding loop keeps allocating in the JS heap; inside the 512 MB container V8's heap limit (~130 MB) can be reached before the runner has received 1 MB of output when stdio forwarding is slow. Reproduced in isolation with the original program: 1 of 4 runs `runtime_error` (OOM), 3 of 4 `output_limit`. The application behaved honestly (the sandbox stopped the runaway memory and reported the V8 error); the test case was made deterministic by flooding with `while(true)require("fs").writeSync(1,"xxxx…")`, which blocks on the container's stdout pipe so the bytes reach the runner and the 1 MB cap fires: 4 / 4 isolated runs `output_limit` (3.1–4.1 s), then `runner.test.ts`: **54 / 54 pass** in 174.8 s (`v36g-rerun-runner.log`).
   - The failing run log is kept as `v36g-final-tests.log`; the post-fix full-suite re-run (`v36g-final-tests2.log`) passed 209 / 209 in 708.4 s.
7. **Debug / terminal / shell temp-dir cleanup on Windows: retry added.** After run 2 (209 / 209), checking `%TEMP%` showed one `uncode-dbg-*` directory left behind per full run (2 of ~90 debug sessions across runs 1–2) although all containers were gone and the cleanup tests passed. Root cause: `debug.ts`, `shell.ts` and `terminal.ts` deleted their session directory with a single `rm()` whose error was ignored; on Windows a delete can fail transiently while Docker Desktop is still releasing the bind mount. Fix: all three now retry the delete up to 8 times at 400 ms, the same approach `lsp.ts` already used (`rmDir`). `server.ts sweepOrphans` (stale `uncode-dbg/term/lsp/sh-*` directories older than 1 hour removed on runner start) remains the safety net for a hard-killed runner. Verified: an isolated 10-session Python debug probe (start → breakpoint → stop) had every directory removed by the application in 2–118 ms after stop (10 / 10). After run 4, `%TEMP%` still contained one `uncode-dbg-*` directory from a Python debug session in that run (`uncode-dbg-qXVpsm`, created 16:37:41); the leak did not reproduce in isolation and its exact cause under full-suite load was not identified — the runner removes such leftovers on its next start once they are older than 1 hour.
8. **Run 3 (full suite on the final code): 209 tests, 207 pass, 2 fail — transient Docker timeouts; both files passed in runs 1 and 2 and on re-run.** `sandbox.test.ts:124` "process limit blocks a thread bomb" was stopped at the test timeout (30.9 s, status `timeout` instead of `success`), and `server.test.ts:88` "concurrency is capped at 4 and the queue rejects overflow" (33.6 s) saw a 200 job not return stdout `1`. Neither file's test code nor the application code it exercises changed between run 2 and run 3 (the only changes were the temp-dir retry in `debug.ts`/`shell.ts`/`terminal.ts` and the deterministic JavaScript output-limit test program). The unrelated user containers `vidhi-live-backend-1` / `vidhi-live-web-1` (not touched by this work) were observed restarting around this time. Re-running the two files together: **26 / 26 pass** in 119.6 s (`v36g-rerun-sandbox-server.log`). Run 4 on the same final code passed **209 / 209** in 556.4 s (`v36g-final-tests4.log`).

Test-harness corrections (not application defects):

- `e2e-v35-debug.mjs` once failed at its `editActiveFile('main.cpp', …)` step (synthetic clipboard-paste timed out, 1 of 2 attempts — a harness flake, the app was fine); the retry ran 35/35 and its JSON/out were saved as `.final3`.
- `v36-bench.mjs`: the shell section first reported "timeout waiting for prompt" for `gcc` because the harness regex expected a newline directly before the output, while the PTY emits the bracketed-paste-off escape `ESC[?2004l` before the command output. A raw-output probe showed `gcc -O0 mod*.c main.c -o /tmp/bench_app && /tmp/bench_app` → `43920` → prompt in 2086 ms; the regex was corrected and the recorded run reports 1524 ms. The Python and Java debug benchmark programs were extended (same structure, more statements) so that three `next` steps do not end the program before the continue-to-exit measurement is taken.
- `e2e-v35-debug.final.out` / `.final2.out` and `e2e-v36-debug.final.out` are kept on disk as records of the failed runs before the `jsdbg.mjs` fix; the passing runs are `.final3` and `.final2` respectively.

---

## 12. Known limitations (honest)

**Language intelligence**

- Python uses `pylsp` 1.14.0 (python-lsp-server with jedi, pyflakes, pycodestyle, autopep8), not basedpyright/pyright. `pylsp` does not advertise workspace symbols, so that action is disabled with the reason "Not supported by this server".
- Capabilities are whatever each server advertises; actions a server does not advertise are shown as unsupported and disabled. Java language-server start-up is slow (~9–13 s) because it is a JVM server; the first hover takes ~4–5 s.
- Language servers run with `pylsp`/JDT LS on single-file workspaces copied into a read-only container; changes are streamed via `didChange` while the editor holds the content, and the container is stopped after 30 minutes maximum lifetime or when the least recently used of 2 sessions is evicted.
- Java LSP works for default-package files; packages are resolved inside the workspace copy (the runner test uses `package app;`). The debugger does not support packages (below).

**Debuggers** — see the list at the end of section 6 (Java default package only, safe watch/condition subset without method calls, arrays/objects in the watch list are length/type only, C/C++ step-out at call site, C/C++ debug always `-g -O0`, JS pause cannot break a tight synchronous top-level loop, JS plain `.js` only).

**Terminal subsystem**

- The project shell is an isolated bash inside Docker, not the host terminal; it has no `make`, `git`, `pip3`, `zip`/`unzip`, editors, `strace`, `sudo`, `ssh`, `htop`, `file` (documented on the page and in `SHELL_DOC`), and no network (`curl`/`wget` exist but cannot connect).
- Shell changes never touch the saved project (private copy, discarded on exit) — users must edit files in the editor to save them.
- The editor "Terminal" tab is an interactive program console (stdin to the active program), not a shell; it is kept from V3.5 unchanged in purpose.

**Security / deployment**

- **Not safe for public multi-user hosting.** Loopback only, no TLS, no auth on local execution endpoints, optional account only for saved projects/history; token in `localStorage`; no CSP; rate limiting only on login; `/compilers` is not queued against the run concurrency cap.
- **Image CVE scan is BLOCKED** (Trivy not installed; Docker Scout requires a Docker Hub login). No claim is made that the image has no known vulnerabilities.
- No kernel-level isolation beyond Docker defaults (default seccomp, no user-namespace remapping verified, no gVisor/Kata, no custom AppArmor/SELinux profile); Docker daemon is trusted.
- Windows host: containers run in Docker Desktop's Linux VM; host filesystem protections rely on Docker's bind-mount semantics for per-job temp directories under `%TEMP%`.
- Orphan containers from a killed runner are swept on the next runner start; stale temp dirs are swept when older than 1 hour.
- Evidence lives in `%TEMP%\uncode-e2e` on this machine, not in the repository.

---

## 13. Features not implemented / blocked

| Item | Status | Reason / alternative |
| --- | --- | --- |
| Docker image CVE scan | `BLOCKED` | Trivy not installed; Docker Scout needs a Docker Hub login. User action required (section 8). |
| basedpyright / pyright Python server | `NOT IMPLEMENTED` | `pylsp` 1.14.0 (maintained, with jedi/pyflakes/pycodestyle/autopep8) is used instead; workspace symbols therefore unsupported and shown as such. |
| Java method calls / `new` / casts in watch and condition expressions | `NOT IMPLEMENTED` | Safe documented subset only; unsupported expressions show "Cannot evaluate". |
| Java packages in the **debugger** | `NOT IMPLEMENTED` | Debug entry must be `Main.java` in the default package (JDI class name is the file name). The language server does handle packages. |
| C/C++ debugging of optimised builds | `NOT IMPLEMENTED` | Debug sessions always build `-g -O0`; `<optimized out>` values are not claimed. |
| JavaScript source maps / TypeScript debugging | `NOT IMPLEMENTED` | Only plain `.js` is accepted by the path policy; no transpilation. |
| JavaScript pause in a tight synchronous top-level loop | `NOT IMPLEMENTED` (technical limit of V8 `Debugger.pause`) | Use Stop or the session timeout; documented in the UI and README. |
| Unrestricted host shell / host terminal | `NOT IMPLEMENTED` by design | Isolated project terminal in Docker with documented commands instead. |
| AI / ML / LLM features, API keys, cloud AI | `NOT IMPLEMENTED` by requirement | None present. |
| Public multi-user hosting, TLS, SSO, per-user isolation of local runs | `NOT IMPLEMENTED` | Local single-user tool only; security review not complete. |
| gVisor / Kata / user-namespace remapping / custom seccomp, CSP headers | `NOT IMPLEMENTED` | Listed as remaining hardening items in the security audit. |

---

## 14. Files added or updated in V3.6

Compared with the V3.5 report timestamp (`V3_5_COMPLETION_REPORT.md`, untouched):

**Runner (`uncode/runner/`)**

- New: `lsp.ts` (language-server session manager), `shell.ts` + `ptybroker.py` (isolated project terminal), `toolchains.ts` (compiler/runtime manager detection + real probes), `lsp.test.ts`, `shell.test.ts`, `toolchains.test.ts`, `stage-d.test.ts`, `debug-v36.test.ts`, `debug-config.test.ts`
- Updated: `Dockerfile` (clang, clangd, OpenJDK 25, pylsp + plugins, npm, TypeScript, typescript-language-server, Eclipse JDT LS), `debug.ts`, `gdbdrv.py`, `pydbg.py`, `JavaDbg.java`, `jsdbg.mjs` (exit-event fix), `runner.ts`, `languages.ts`, `server.ts`, `projects.ts`, `debug.ts` / `shell.ts` / `terminal.ts` (temp-dir cleanup retry on Windows), `runner.test.ts` (deterministic JavaScript output-limit flood program), `debug-v35.test.ts`, `debug.test.ts`, `sandbox.test.ts`, `server.test.ts`, `web.test.ts`
- Unchanged: `package.json` (zero dependencies), `paths.ts`, `store.ts`, `terminal.ts` (program console), `recovery.test.ts`, `terminal.test.ts`, etc.

**Web (`uncode/web/`)**

- Updated: `app/compilers/page.tsx` (8 toolchains, probe details, re-check), `app/components/CodeEditor.tsx` (Monaco language-intelligence providers + settings), `app/components/Header.tsx` (Terminal nav), `app/debug/page.tsx` (conditions, temporary breakpoints, watchpoints, Java pause/threads, async frames), `app/editor/page.tsx` (layouts/split, history, move, drag-and-drop, project settings, cross-project search, problem navigation, LSP status), `app/lsp.ts` (new: LSP client/availability manager), `app/page.tsx` (dashboard content search), `app/terminal/page.tsx` (rewritten: isolated project terminal with xterm.js), `app/lib.ts`, `app/globals.css`, `package.json` / `package-lock.json` (added `@xterm/xterm`, `@xterm/addon-fit`)

**Docs**

- `README.md` rewritten for V3.6; new `V3_6_BASELINE_AUDIT.md` (Stage A), `V3_6_SECURITY_AUDIT.md` (Stage G), `V3_6_COMPLETION_REPORT.md` (this file). `V3_5_COMPLETION_REPORT.md` unchanged. No AI/ML/LLM packages, no API keys, no external services were added; the runner still has no npm dependencies.

---

## 15. Running UNCODE on Windows — exact steps, dependencies, admin actions

### Dependencies the user must install (host)

- **Node.js 22.18 or newer** (24 recommended) with npm — verified here with v24.20.0 / npm 11.19.0.
- **Docker Desktop** (or Docker Engine) running — verified here with Docker 29.9.2.
- Nothing else: GCC/G++/Clang/Clang++ 21, GDB 17.1, Python 3.14 + pylsp, OpenJDK 21 and 25, Node 22, clangd, Eclipse JDT LS, TypeScript and typescript-language-server are all inside the `uncode-worker` image. No host compilers, language servers or Python/Java packages are needed or used.

### Actions requiring administrator permission

- **None were performed in V3.6.** No system software was installed, no PATH was changed, no Windows setting was modified and no administrator permission was requested during this work.
- If Node.js or Docker is missing on a fresh machine, `setup.ps1` checks for them and asks before installing anything with winget (that would require elevation/permission from the user).
- Optional, only to unblock the image CVE scan: `winget install AquaSecurity.Trivy` (installs system software — needs the user's permission) or `docker login` with a Docker ID for Docker Scout. Neither was done.

### Steps (PowerShell, from the `uncode` folder)

```
cd "C:\Users\VARUN REDDY\Documents\Qoder\2026-12-27\fea79d28\uncode"
powershell -ExecutionPolicy Bypass -File setup.ps1     # checks Node/Docker, builds uncode-worker, prints in-container tool versions, npm install + build in web, runs the test suite
powershell -ExecutionPolicy Bypass -File start.ps1     # starts runner on 127.0.0.1:4000 (health-checked) and web in production mode on 127.0.0.1:3000
```

Then open **http://127.0.0.1:3000** in Chrome. Pages: `/` dashboard, `/editor` project editor, `/debug` debugger, `/terminal` isolated project terminal, `/workspace` templates/tests/account, `/compilers` compiler & runtime manager. Git Bash / Linux / macOS: `sh setup.sh` and `sh start.sh`.

Manual alternative (separate terminals):

```
cd uncode\runner && npm run image        # docker build -t uncode-worker .   (only after Dockerfile changes)
cd uncode\runner && npm start            # runner on http://127.0.0.1:4000
cd uncode\web && npm install && npm run build && npm start   # web on http://127.0.0.1:3000
```

Keep UNCODE local and single-user: do not expose ports 4000 or 3000 to a network.

---

## 16. Reproducing and evidence

```
cd uncode/runner && npm test                                  # 209 tests, real Docker (~10–12 min)
cd uncode/runner && npm start                                 # runner on 127.0.0.1:4000 (separate shell)
cd uncode/web && npm run build && npm start                   # production build on 127.0.0.1:3000
node %TEMP%\uncode-e2e\e2e-v36-compilers.mjs                  # browser suites expect Chrome on CDP 127.0.0.1:9333 and a fresh runner DB
node %TEMP%\uncode-e2e\e2e-v36-editor.mjs
node %TEMP%\uncode-e2e\e2e-v36-terminal.mjs
node %TEMP%\uncode-e2e\e2e-v36-lsp.mjs
node %TEMP%\uncode-e2e\e2e-v36-debug.mjs
node %TEMP%\uncode-e2e\e2e-v35-dashboard.mjs  (and e2e-v35-editor.mjs, e2e-v35-editor2.mjs, e2e-v35-terminal.mjs, e2e-v35-debug.mjs, e2e-v35-debug-legacy.mjs)
cd %TEMP%\uncode-e2e && node v36-bench.mjs                    # 60 performance measurements, real Docker
cd %TEMP%\uncode-e2e && node v36-cpu-stress.mjs both          # CPU quota stress + uncapped control
cd uncode/web && npm audit --omit=dev
docker scout quickview uncode-worker:latest                   # currently fails: login required
```

Do not run browser suites, the benchmark or the runner test suite at the same time (they share Docker and the runner ports).

Evidence files (in `%TEMP%\uncode-e2e`, Git Bash `/tmp/uncode-e2e`):

- **Runner tests**: `v36g-final-tests4.log` (final full suite on the final code: 209 tests, 209 pass, 0 fail, 0 skipped, 556.4 s), `v36g-final-tests2.log` (earlier full run: 209 / 209, 708.4 s), `v36g-final-tests3.log` (207 / 2 transient Docker timeouts — section 11 item 8), `v36g-final-tests.log` (first full run: 209 tests, 200 pass, 9 fail — causes and fixes in section 11 item 6), `v36g-rerun-lsp.log` (8/8, 70.8 s), `v36g-rerun-runner.log` (54/54, 174.8 s), `v36g-rerun-sandbox-server.log` (26/26, 119.6 s), `v36g-sandbox.log` (16/16, 59.8 s), `v36f-server-test.log` (10/10, 54.0 s), `v36-baseline-tests.out` (V3.5 baseline 150/150), `final-runner-tests.out` (V3.5 final 150/150)
- **Builds**: `v36f-web-build.log`, `v36-baseline-web-build.log`, `final-web-build.log`
- **Benchmarks**: `v36-bench.mjs`, `v36-bench.out`, `v36-bench.json`, `v36-cpu-stress.mjs` (CPU stress numbers in `V3_6_SECURITY_AUDIT.md` §4)
- **Browser suites**: `e2e-v36-compilers.out/.json`, `e2e-v36-editor.final.out/.rerun.out` + `.json`, `e2e-v36-terminal.final.out/.rerun.out` + `.json`, `e2e-v36-lsp.final.out/.rerun.out` + `.json`, `e2e-v36-debug.final2.out/.rerun.out` + `.json`; `e2e-v35-dashboard.final.out`, `e2e-v35-editor.final.out`, `e2e-v35-editor2.final.out`, `e2e-v35-terminal.final.out`, `e2e-v35-debug.final3.out`, `e2e-v35-debug-legacy.final.out` (+ their `.json`)
- **Screenshots**: V3.5 `v35-01 … v35-22` (dashboard, editor, recovery, settings, terminal, C++/JS/C/Python/Java debugging); V3.6 `v36-01-debug-c-cond.png`, `v36-02-debug-c-watchpoint.png`, `v36-03-debug-java-paused.png`, `v36-04-debug-js-async.png`, `v36-05-dashboard-search.png`, `v36-05-debug-entry.png`, `v36-05-editor-*.png` (focus, history, jump, moved, problems, run-c11, settings, split), `v36-06-terminal.png`, `v36-07-compilers.png`, `v36-lsp-*.png` (hover, references, rename, quick fix, symbols, Java outline/problems, JS definition, `.txt` disabled)
- **Docs**: `uncode/V3_6_BASELINE_AUDIT.md`, `uncode/V3_6_SECURITY_AUDIT.md`, `uncode/V3_6_COMPLETION_REPORT.md`, `uncode/README.md`, untouched `uncode/V3_5_COMPLETION_REPORT.md`

---

## 17. Final status table

| Area | Status |
| --- | --- |
| Stage A — V3.5 baseline audit (`V3_6_BASELINE_AUDIT.md`) | `VERIFIED` |
| Stage B — C debugger (GDB: conditional/temporary breakpoints, watchpoints, stepping, signals, pause/stop) | `VERIFIED` (runner tests + browser E2E) |
| Stage B — C++ debugger (GDB: STL children, inheritance, templates, watchpoints, signals) | `VERIFIED` (runner tests + browser E2E) |
| Stage B — Python debugger (bdb: conditional/temporary, nested containers, exceptions, pause/stop) | `VERIFIED` (runner tests + browser E2E) |
| Stage B — Java debugger (JDI: pause eliminated, threads, safe watch subset, boxed/array/object display) | `VERIFIED` (runner tests + browser E2E) |
| Stage B — JavaScript debugger (Node inspector: conditional/temporary, async frames, unhandled rejection, pause/stop) | `VERIFIED` (runner tests + browser E2E) |
| Stage C — Language intelligence (clangd, pylsp, Eclipse JDT LS, TypeScript LS; availability manager; honest unsupported states) | `VERIFIED` (8 LSP tests + 38 browser checks) |
| Stage D — Editor and project management (layouts, split, themes, folding/brackets/auto-indent, file history, move/drag-and-drop, project settings, content search, problem navigation) | `VERIFIED` (6 + 15 + 8 runner tests + 51 browser checks + V3.5 editor suites) |
| Stage E — Isolated project terminal subsystem (bash PTY in Docker, tabs, resize, Ctrl+C, limits, documented commands, private copy) | `VERIFIED` (14 runner tests + 45 browser checks) |
| Stage F — Compiler & runtime manager (17 checks, 8 toolchains incl. Clang/Clang++/OpenJDK 25, real probes, re-check, no silent installs) | `VERIFIED` (3 runner tests + 25 browser checks) |
| Stage G — Security hardening and resource enforcement (CPU stress proof, sandbox tests, audit document) | `VERIFIED` (`sandbox.test.ts` 16/16; `V3_6_SECURITY_AUDIT.md`) |
| Stage H — Tests and benchmarks (209 runner tests, 339 browser checks, 60 benchmark measurements) | `VERIFIED` |
| Stage I — Regressions fixed (JS debugger exit event + earlier fixes) | `VERIFIED` (re-tested at API, runner and browser levels; final suite clean) |
| Stage J — This completion report (separate from the untouched V3.5 report) | This document |
| Vulnerability scan: `npm audit --omit=dev` / runner zero deps | `VERIFIED` (0 vulnerabilities) |
| Vulnerability scan: worker image CVE scan | `BLOCKED` (Trivy not installed; Docker Scout login required) — not claimed clean |
| Java watch method calls, Java packages in debugger, optimised C/C++ debugging, JS source maps | `NOT IMPLEMENTED` (documented limitations) |
| Unrestricted host shell / host terminal | `NOT IMPLEMENTED` by design (isolated Docker terminal instead) |
| AI / ML / LLM / API keys | `NOT IMPLEMENTED` by requirement |
| Public multi-user hosting | `NOT IMPLEMENTED` / not claimed safe — local single-user only |

**V3.6 is implemented and verified on this machine; the remaining blocked item is the Docker image CVE scan, which requires a user action (Trivy install or Docker Hub login).**
