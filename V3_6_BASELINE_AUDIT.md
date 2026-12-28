# UNCODE V3.6 — Stage A: V3.5 Baseline Audit

Date: 2026-12-28 (baseline measured before any V3.6 change)
Scope: inspect the V3.5 repository, verify the V3.5 baseline is green, map every V3.5 gap against the V3.6 specification. The V3.5 completion report (`V3_5_COMPLETION_REPORT.md`) is left untouched.

## 1. Environment

| Item | Value |
| --- | --- |
| Host OS | Windows_NT 10.0.26300, Git Bash |
| Node.js / npm (host) | v24.20.0 / 11.19.0 |
| Docker | 29.9.2 (Docker Desktop, running) |
| Host compilers / language servers | none installed (`clangd`, `gcc`, `java`, `pyright`, `typescript-language-server` all missing on host) — UNCODE does not need them, everything runs in Docker |
| Web stack | Next.js 16.5.3, React 19.2.3, Tailwind v4, monaco-editor 0.53, @monaco-editor/react 4.7, TypeScript 5 |
| Runner stack | Node 24 native TypeScript, zero npm dependencies, `node:sqlite` |

### Worker image `uncode-worker:latest`

- Id `sha256:d84c2fa9…e66fd5ec`, built 2026-12-27T13:00:55Z, size 1,413,373,820 bytes (1.41 GB)
- Base `eclipse-temurin:21-jdk`, Ubuntu 26.04.1 LTS
- Tools: gcc 15.2.0, g++ 15.2.0, GNU gdb 17.1, Python 3.14.4, javac/openjdk 21.0.13.1, Node v22.22.1
- **Missing in image:** clang, clang++, clangd, lldb, jdtls, pyright/basedpyright, typescript-language-server, npm, pip3, make, git, trivy

## 2. Baseline verification (V3.5, before V3.6 changes)

### Runner test suite (real Docker, real compilers, real debuggers)

Command: `cd runner && npm test` (`node --test --test-concurrency=1`)

```
ℹ tests 150
ℹ suites 0
ℹ pass 150
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 251818.8603
EXIT:0
```

150 passed, 0 failed, 0 skipped, exit code 0, 251.8 s. Log: `%TEMP%\uncode-e2e\v36-baseline-tests.out`.

Test files: `runner.test.ts` (5-language compile/run/limits), `sandbox.test.ts` (container flags, network, read-only, capabilities, memory, pids, fsize), `debug.test.ts` (C/C++/Python/Java/JS basic debugging), `debug-v35.test.ts` (C++ STL, multi-file, signals, pause, JS scopes/exceptions/nested require/inspector isolation, concurrent sessions), `terminal.test.ts` (program console), `projects.test.ts`, `recovery.test.ts`, `server.test.ts`, `store.test.ts`, `web.test.ts`. 10 test files, 100 `test(` declarations (subtests expand to 150).

### Web production build

Command: `cd web && npm run build` → `✓ Compiled successfully in 5.3s`, TypeScript OK, 7 static pages (`/`, `/compilers`, `/debug`, `/editor`, `/workspace`, `/_not-found`), exit code 0. Log: `%TEMP%\uncode-e2e\v36-baseline-web-build.log`.

### V3.5 browser E2E artifacts (from the V3.5 session, in `%TEMP%\uncode-e2e`)

`e2e-v35-debug.mjs` (C++/JS, 35 checks) and `e2e-v35-debug-legacy.mjs` (C/Python/Java, 26 checks) both passed against the V3.5 production build (152 browser checks total in V3.5). Some of their assertions encode V3.5 *limitations* (Java pause unsupported, Java watches limited to names/fields/indexes, Java arrays shown as `length 3`, std::vector raw) and must be rewritten for V3.6 when those limitations are removed.

## 3. Repository inventory

```
uncode/
  runner/  server.ts (HTTP API 127.0.0.1:4000), runner.ts (docker sandbox for run/compile),
           sandbox.ts-like flags in runner.ts, debug.ts (debug session manager),
           gdbdrv.py (GDB Python driver), pydbg.py (bdb driver), jsdbg.mjs (Node inspector driver),
           JavaDbg.java (JDI driver, precompiled into image at /opt/dbg),
           terminal.ts (program console), projects.ts + store.ts (SQLite), paths.ts, languages.ts,
           Dockerfile, 10 *.test.ts files
  web/     app/page.tsx (dashboard), app/workspace/page.tsx, app/editor/page.tsx,
           app/debug/page.tsx, app/compilers/page.tsx, app/lib.ts, app/diagnostics.ts,
           app/components/{CodeEditor,Header,OutputPanel,TerminalPanel,theme}.tsx
  *.md     V3_5_COMPLETION_REPORT.md (do not modify; V3.6 gets its own report), V3_6_BASELINE_AUDIT.md (this file)
  setup.ps1/sh, start.ps1/sh, .github/workflows/ci.yml
```

### Runner HTTP API (existing)

`GET /health`, `GET /compilers`; `POST /stop`, `/run`, `/compile`, `/debug/{start,poll,cmd,stop}`, `/account/*`, `/projects/*`, `/term/{start,poll,cmd,input,signal,stop}`. Body cap 400,000 B; run queue 24 / 4 concurrent; debug 3 concurrent, 60 s idle timeout, 2 MB output cap, 600 s hard timeout; terminal 4 concurrent, 120 s idle, 1 MB output/input caps, 5–600 s timeout; projects SQLite limited to 200 projects / 20 files / 300 KB / 50 dirs; paths regex-validated on both web and runner (`paths.ts`).

### Sandbox flags (every run / compile / debug / terminal container)

`--network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges --user=65534:65534 --memory=512m --memory-swap=512m --cpus=1 --pids-limit=64 (128 JDI) --ulimit fsize=10000000 --tmpfs /tmp:size=64m,exec --mount src=<fresh temp dir>,dst=/w[,readonly] --pull=never --init --rm`, plus `timeout -s KILL`, no Docker socket, ports never published (Node inspector binds 127.0.0.1 inside the container only).

## 4. Gap analysis against the V3.6 specification

### 2. Debuggers

| Requirement | V3.5 state | V3.6 work (Stage B) |
| --- | --- | --- |
| C/C++ conditional breakpoints | none | GDB `Breakpoint` subclass evaluating condition at hit |
| C/C++ temporary breakpoints | none | GDB `temporary=True` |
| C/C++ watchpoints | none | hardware watchpoints `WP_WRITE/WP_READ/WP_ACCESS` (C/C++ only; unsupported elsewhere must be stated) |
| C/C++ STL inspection | pretty-printer text only, no children (`std::vector` children `undefined`) | expose `gdb.default_visualizer().children()` for string/vector/map/set/nested; base classes via `is_base_class`; filter `_vptr` |
| C/C++ classes, templates, inheritance, signals | base fields shown; SIGSEGV/SIGABRT reported; `-g -O0` builds | inheritance/template fields with pretty children; document `-O0` debug builds and `<optimized out>` |
| Python conditional / temporary breakpoints | none | driver-level condition evaluation in frame + temporary points |
| Python pause/continue/stop, multiple sessions, nested objects | works; sessions isolated by container | keep + test condition/temporary and nested objects |
| Java pause | **unsupported** (synchronous driver; runner returns 400; UI disables button) | async stdin command reader + `vm.suspend()/resume()`, pause while running, resume/step after pause |
| Java threads | only faulting thread | stopped event lists all threads; select a thread to inspect |
| Java watches | names / `this` / fields / `[i]` / `.length` only | recursive-descent evaluator: literals, unary/binary/comparison/logical/ternary, string concat, parentheses, fields, indexes, `.length`; clear `Cannot evaluate: …`; no method calls |
| Java value display | arrays `length N`, objects `Type@hash` | boxed values unwrapped, arrays `int[3] {1, 2, 3}`, objects `Type{field=value, …}` |
| JavaScript conditional / temporary breakpoints | none | CDP `condition`; temporary = remove after first hit |
| JavaScript async / promises | call stack stops at `file:///w/` frames only; exception pause modes | `Debugger.setAsyncCallStackDepth`, async frames flagged; unhandled rejection pause; tests |
| JavaScript pause in tight synchronous loop | documented as not possible | empirically re-test at top level and inside functions; document result honestly |
| JS stop / timeout | runner kills container | keep + test against infinite loop |
| JS source maps | none | not applicable (plain `.js` only, no transpilation, `.map` not accepted by path policy) — document |
| Breakpoint/step variable values | genuine GDB/bdb/JDI/V8 interfaces | unchanged, no simulation |

### 3. Code intelligence — **completely absent in V3.5**

No language servers; Problems panel parses compiler output only. V3.6 (Stage C): clangd, basedpyright (or maintained alternative), Eclipse JDT LS, TypeScript LS installed in the worker image; runner LSP session manager (stateful JSON-RPC over container stdin/stdout, whitelisted methods, path validation); Monaco providers (completion, hover, definition, references, rename, signature help, document symbols, workspace symbols, formatting, code actions) + diagnostics; availability manager and honest "unavailable" status; `/compilers` integration; tests.

### 4. Editor

Present: tabs, explorer, highlighting, find/replace, go to line, minimap toggle, font size, tab size, word wrap, auto-save option, unsaved dots, Ctrl+S/Ctrl+Enter, draft recovery, Problems panel, diagnostics markers.
Missing: split editor, themes (only light/dark toggle in header), drag-and-drop file move, file history/recovery beyond the single draft, multiple layouts, folding/bracket/auto-indent explicit config, problem navigation (next/prev), large-file perf evidence, LSP IntelliSense. → Stage D.

### 5. Terminal

V3.5 `terminal.ts` runs the active project program with stdin — a program console, not an OS terminal. V3.6 (Stage E): separate **project shell terminal** subsystem inside a Docker worker (line-oriented command execution with persistent `cwd`/`env`, per-command exit codes, stdout/stderr separation, multiple tabs, clear, stop, timeout/output limits, cleanup, read-only rootfs + read-only `/w`, writable only `/tmp`; documented command set and explicit "isolated project shell, not host terminal" labeling). No TTY/resize (no pty available without extra software) — document honestly; "safe resizing" maps to no-op/fixed-size handling with explanation.

### 6. Project management

Present: create/open/rename/delete, nested folders (≤5 segments), multiple files (≤20), rename/delete files, save / save all, recent projects, templates, import/export JSON (workspace page), search across project files, draft recovery, path validation.
Missing: drag-and-drop move, project settings (compiler/debugger options), file history (multi-version recovery), cross-project search, authorization hardening review. → Stage D.

### 7. Compiler / runtime manager

Present: `/compilers` runs real probes inside the worker for GCC, G++, CPython, OpenJDK, Node.js and starts real debug sessions for GDB (C, C++), bdb, JDI, Node inspector.
Missing: Clang / Clang++ (not installed in image), install instructions and missing-dependency explanations for absent tools, language-server availability, "verify again" action, multiple versions. → Stage F.

### 8. Security

Present baseline controls listed in section 3. Missing: proof of CPU enforcement under stress, audit document, image vulnerability scan (Trivy not installed; Docker Scout requires login → must report honestly, never "clean" without a completed scan), explicit review of LSP/terminal additions, WebSocket/local-exposure review. → Stage G.

### 9–10. Performance & testing

No recorded V3.6 benchmarks yet. All 150 V3.5 tests are preserved; obsolete limitation assertions (Java watch expressions in `debug.test.ts:377`, std::vector children in `debug-v35.test.ts:92`, legacy browser E2E Java pause/watch notices) will be updated to assert the new behaviour, not removed. New: `debug-v36.test.ts`, LSP/terminal/project/compiler/security/perf tests, browser E2E on the final production build.

### 11. UI

All existing pages styled consistently (Tailwind design system, 7 pages). V3.6 adds: debugger breakpoint condition/temporary controls, watchpoint panel, Java pause enablement, thread list, async stack labels; LSP status and IntelliSense; split editor, themes, problem navigation; terminal subsystem tabs (distinct from program console); compiler manager cards; settings. Every control must be wired to real behavior. → Stages B, C, D, E, F.

## 5. Stage plan

A (this document) → B debugger limitations → C language servers → D editor & project management → E secure terminal subsystem → F compiler manager → G security hardening & resource enforcement → H tests & benchmarks → I regression fixes → J `V3_6_COMPLETION_REPORT.md` (separate from the untouched V3.5 report).
