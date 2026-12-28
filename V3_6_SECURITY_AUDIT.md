# UNCODE V3.6 — Stage G: Security Audit and Resource Enforcement

Date: 2026-12-28
Host: Windows 10.0.26300, Git Bash, Node.js v24.20.0, Docker 29.9.2 (Docker Desktop), 28 logical CPUs (`nproc` = 28)
Worker image: `uncode-worker` — id `sha256:c7b43450bd0448a151542d67816714dd4d90ec7f2d24764f9fcdb8bd8431105d`, built `2026-12-28T08:42:32.976840255Z`, size 2,768,535,886 bytes (2.77 GB)

This document records the security controls implemented in the runner (`runner/`), how each one was verified by a real test, and what is **not** verified. Nothing here is inherited from a previous version: every claim below was either re-executed in V3.6 or is marked as code inspection.

> **Status of the application: local, single-user tool.** UNCODE binds to `127.0.0.1` only, has no TLS, no CORS and no authentication on its execution and local-project endpoints. It must not be exposed to a public network or shared between multiple users until authentication, authorisation, transport security and a real penetration test exist. UNCODE does **not** claim to be safe for public multi-user hosting.

## 1. Threat model and trust boundaries

| Party | Trust |
| --- | --- |
| The user running UNCODE on their own computer | Trusted. Controls single browser client. |
| Project source code submitted for compile / run / debug / terminal | **Untrusted.** May be malicious: fork bombs, memory bombs, infinite loops, network exfiltration attempts, writes to the host, attempts to read host files or credentials. |
| The project shell terminal (Stage E) | **Untrusted input.** Every keystroke is treated as hostile code running in the container. |
| The Docker daemon / Docker Desktop | Trusted infrastructure. UNCODE does not defend against a compromised Docker daemon or host kernel. |
| The web browser | Same-origin client served by Next.js on `127.0.0.1:3000`; the Next.js server proxies `/api/*` to the runner on `127.0.0.1:4000`. |

Trust boundary: **all untrusted code runs inside a throwaway `uncode-worker` container** spawned by the runner for exactly one job (or one session). Nothing from the submitted project is executed on the host; the host only runs Node.js (runner + Next.js) and the `docker` CLI.

## 2. Container isolation controls per role

Every container is created with `docker run --rm -i --init --pull=never` and a unique name, and is removed when the process exits. No role ever mounts the Docker socket, the host filesystem root, the user's home directory or any credential store; no role publishes a port (`-p`/`--publish` is never used); no role is `--privileged`; no role adds capabilities.

| Flag | run / compile (`runner.ts`) | debug (`debug.ts`) | program console (`terminal.ts`) | project shell (`shell.ts`) | language server (`lsp.ts`) |
| --- | --- | --- | --- | --- | --- |
| `--label uncode.role=` | `run` | `debug` | `terminal` | `shell` (+ `uncode.session=<id>`) | `lsp` |
| `--network=none` | yes | yes | yes | yes | yes |
| `--read-only` rootfs | yes | yes | yes | yes | yes |
| `--cap-drop=ALL` | yes | yes | yes | yes | yes |
| `--security-opt=no-new-privileges` | yes | yes | yes | yes | yes |
| `--user` | `65534:65534` (nobody) | same | same | same | same |
| `--memory` / `--memory-swap` | 512m / 512m | 512m / 512m | 512m / 512m | 512m / 512m | 768m (1g for Java) |
| `--cpus=1` | yes | yes | yes | yes | yes |
| `--pids-limit` | 64 | 64 (128 for JDI) | 64 | 64 | 128 (256 for Java) |
| `--ulimit fsize` | 10,000,000 B | 10,000,000 B | 10,000,000 B | 10,000,000 B | not set (in-memory workspace) |
| `--tmpfs /tmp` | `size=64m,exec` | `size=64m,exec` | `size=64m,exec` | `size=64m,exec` | `size=64m,exec` (`192m` for Java) |
| Bind mount(s) | per-job temp dir → `/w` (read-write for compile, **read-only** for run) | per-session temp dir → `/w,readonly` | per-job temp dir → `/w,readonly` | **private copy** of project → `/w` (read-write, discarded at end); `ptybroker.py` → `/opt/uncode/ptybroker.py,readonly` | per-session temp dir → `/w` (language server workspace copy) |
| Docker socket in container | never | never | never | never | never |
| Process wrapper | `timeout -s KILL <sec+2> <cmd>` | `timeout -s KILL <maxSeconds> sh -c <cmd>` | `timeout -s KILL <timeout+5> sh -c <cmd>` | Node timers + `docker kill` (500 ms retry) | `timeout -s KILL 1800 <server>` |

Existing tests prove the flags are really applied by Docker, not just passed as strings: `docker inspect` is used in `sandbox.test.ts` ("run container flags are enforced", "debug container flags are enforced for Python/Java/C++/JavaScript"), `lsp.test.ts` ("language server containers run sandboxed: no network, read-only root, non-root user, CPU/memory/PID limits") and `shell.test.ts` ("isolation: no network, read-only root, no docker socket, no host files or credentials, isolated env"). Inside the container `sandbox.test.ts` also reads `/proc/self/status` and the cgroup files to confirm `uid 65534 65534`, `CapEff: 0000000000000000`, `CapBnd: 0000000000000000`, `NoNewPrivs: 1`, `memory.max=536870912`, `memory.swap.max=0`, `pids.max=64`, `cpu.max=100000 100000`, and `os.path.exists("/var/run/docker.sock") == False`.

## 3. Resource limits, timeouts and caps

| Resource | Limit | Where | Test evidence |
| --- | --- | --- | --- |
| Request body | 400,000 bytes (`413`) | `server.ts` | `server.test.ts` |
| Source size | 200 KB total, 1–20 files, stdin 64 KB | `runner.ts` `validate()` | `runner.test.ts`, `server.test.ts` |
| Run compile timeout | 20 s + 2 s grace, `docker kill` | `runner.ts` | `runner.test.ts` timeout cases for all 5 languages |
| Run execute timeout | 10 s + 2 s grace, `docker kill` | `runner.ts` | `runner.test.ts` infinite-loop cases |
| Run output | 1,000,000 bytes across stdout+stderr → `output_limit` | `runner.ts` `MAX_OUT` | `runner.test.ts` output-limit cases for all 5 languages |
| Run concurrency | 4 concurrent, 24 queued entries, overflow `429` | `server.ts` | `server.test.ts` "concurrency is capped at 4 and the queue rejects overflow" |
| Memory | 512 MB (`--memory=512m --memory-swap=512m`) → exit 137 `memory_limit` | all roles | `sandbox.test.ts` "memory limit kills a runaway allocation" |
| Processes | `--pids-limit=64` (128 JDI, 128/256 LSP) | all roles | `sandbox.test.ts` "process limit blocks a thread bomb" |
| File size / tmpfs | `fsize=10,000,000`; `/tmp` 64 MB (192 MB Java LSP) | all roles | `sandbox.test.ts` "file size and /tmp size limits are enforced" |
| CPU | `--cpus=1` per container | all roles | `sandbox.test.ts` two CPU tests, section 4 below |
| Debug sessions | 3 concurrent (`429`); idle 5–600 s (default 60 s); max 10–3600 s (default 600 s); output cap 2 MB | `debug.ts` | `debug.test.ts`, `debug-v35.test.ts`, `debug-v36.test.ts` |
| Program console sessions | 4 concurrent (`429`); timeout 5–600 s (default 300 s); idle 120 s; 1 MB output; 1 MB input | `terminal.ts` | `terminal.test.ts` |
| Project shell sessions | 4 concurrent (`429`); idle 5–3600 s (default 900 s); max 10–3600 s (default 3600 s); 1 MB output; 1 MB input; 64 KB per input chunk; PTY 20–300 × 5–120 | `shell.ts` `SHELL_LIMITS` | `shell.test.ts` |
| Language server sessions | 2 concurrent (LRU eviction); hard lifetime 1800 s; start timeout 30/30/30/90/45 s; request timeout 20/20/25/45/30 s; 50 MB output cap | `lsp.ts` | `lsp.test.ts` |
| Compiler manager probes | detection 20 s; each probe compile 25 s + run 10 s in separate containers | `toolchains.ts`, `runner.ts` | `toolchains.test.ts` |
| Account login | 5 failed attempts → `429` for 5 minutes; scrypt password hash; 256-bit session token stored as SHA-256 hash, 7-day expiry | `store.ts` | `server.test.ts` |

## 4. CPU resource enforcement — stress evidence

The application enforces one CPU per container with `--cpus=1` (Docker translates this to a cgroup v2 `cpu.max` of `100000 100000`, which the test above reads from inside the container). To prove that the quota is actually enforced under stress — and that the measurement would detect a missing quota — the same multi-process Python workload was run (a) through the application's `run()` path (`--cpus=1`) and (b) in a **control** container started directly with `docker run --cpus=4` using the same image, the same hardening flags and the same read-only workspace, only with a 4-CPU quota. Host: 28 logical CPUs.

Command: `node %TEMP%\uncode-e2e\v36-cpu-stress.mjs both` (script in `%TEMP%\uncode-e2e\v36-cpu-stress.mjs`; workload = N Python `multiprocessing` processes, each spinning until `time.process_time()` reaches the target, then reporting total CPU seconds and wall time).

| Run | Processes × CPU-s | CPU-seconds (sum) | Wall seconds | CPU / wall ratio | Interpretation |
| --- | --- | --- | --- | --- | --- |
| **Capped — application (`--cpus=1`)** | 4 × 1.5 s | 6.00 | **6.07** | **0.99** | 6 CPU-seconds serialised onto one core |
| **Capped — application (`--cpus=1`)** | 8 × 1.0 s | 8.00 | **8.15** | **0.98** | 8 CPU-seconds serialised onto one core |
| Control — direct `docker run --cpus=4` | 4 × 1.5 s | 6.00 | 1.61 (total incl. container start 2.24) | 3.74 | runs in parallel; ratio ≈ 4 cores |
| Control — direct `docker run --cpus=4` | 8 × 1.0 s | 8.00 | 2.12 (total 2.78) | 3.78 | runs in parallel |
| Control — direct `docker run --cpus=4` | 8 × 1.5 s | 12.00 | 3.09 (total 3.71) | 3.89 | runs in parallel |

The capped runs take 3.8–4.0× longer in wall time than the identical workload with a 4-CPU quota, and their CPU/wall ratio is 0.98–0.99 (one core), versus 3.74–3.89 in the control. This proves the application's `--cpus=1` limit is enforced by Docker under a heavier multi-process load, not just measured once.

Two automated tests in `sandbox.test.ts` lock this in:

1. `CPU quota limits a multi-process workload to one core` (4 processes × 1.5 CPU-s; asserts total CPU 5.6–7.0 s, ratio 0.75–1.35, wall ≥ 5.0 s) — passed in 7.32 s.
2. `CPU quota holds under an 8-process stress loop while an uncapped control container finishes in parallel` (new in V3.6: 8 processes × 1.0 CPU-s through the app asserting ratio 0.75–1.35 and wall ≥ 6.8 s; then the same workload in a direct `--cpus=4` control container asserting ratio ≥ 2.0, wall ≤ 5.0 s and control wall < app wall / 2) — passed in 11.97 s.

Latest isolated run of the whole file: `cd runner && node --test --test-concurrency=1 sandbox.test.ts` → **16 tests, 16 passed, 0 failed, 59.8 s** (log `%TEMP%\uncode-e2e\v36g-sandbox.log`).

## 5. Network isolation and local exposure

| Control | Implementation | Evidence |
| --- | --- | --- |
| No network inside any container | `--network=none` on every `docker run` | `sandbox.test.ts` "network access is disabled": only `lo` interface, connecting to `1.1.1.1:80` fails with `OSError 101` (ENETUNREACH), connecting to the host runner `127.0.0.1:4000` gives `ConnectionRefusedError`; `shell.test.ts` isolation test (`curl`/`wget` present but cannot connect) |
| No published container ports | `-p`/`--publish` is never used; debugger/JDI/Node inspector are driven over container stdio, not over TCP | `debug-v35.test.ts` JS inspector loopback-only / no published port; `docker inspect` in sandbox/lsp tests |
| No Docker control from containers | Docker socket is never mounted | `sandbox.test.ts` `/var/run/docker.sock` absent; `shell.test.ts` isolation test; `SHELL_DOC.user` states "no Docker socket" |
| Host services bound to loopback only | runner `server.ts` `.listen(PORT, '127.0.0.1')`; web `next start -H 127.0.0.1` | code inspection; `netstat` during the final runs shows `127.0.0.1:4000` and `127.0.0.1:3000` only |
| No WebSocket surface | All real-time features (run, debug, terminal, shell, language server) use HTTP POST polling of JSON event buffers | code inspection (`server.ts` routes) |
| Web-to-runner path | Next.js rewrite proxies `/api/:path*` to `http://127.0.0.1:4000/:path*` on the same origin (no CORS headers are opened) | `web/next.config.mjs` |
| Polling buffers bounded | Run output 1 MB; debug 2 MB; console 1 MB out + 1 MB in; shell 1 MB out + 1 MB in; LSP 50 MB output cap; finished sessions dropped after 60 s | code inspection + tests above |

Exposure statement: the only listening sockets created by UNCODE are `127.0.0.1:4000` (runner) and `127.0.0.1:3000` (web). Both are reachable only from the local machine. The runner API has **no authentication**; anything that can talk to `127.0.0.1:4000` (e.g. another local process) can submit jobs. This is acceptable for a local single-user tool and is why the application must stay bound to loopback (Section 13).

## 6. Authentication and session security (accounts feature)

- Registration/login: username `^\w{3,30}$`, password 10–200 chars, stored as `scrypt(password, salt=16 random bytes, 32)` with a per-user salt (login for an unknown user hashes against a dummy salt and compares with `timingSafeEqual`, so it does not short-circuit).
- Session tokens: 32 random bytes (hex, 256-bit) returned once to the client; the database stores only `sha256(token)`. Expiry 7 days. Logout deletes the session; deleting the account cascades to projects and run history (`ON DELETE CASCADE`).
- Brute-force throttling: 5 failed logins per name → `429` "Too many attempts. Wait 5 minutes." (`failures` map, 5-minute window).
- All `/account/*` actions except register/login require `Authorization: Bearer <token>` and return `401` without a valid token (`server.test.ts`: "accounts, projects and run history over HTTP" checks forged token → 401, wrong password → 401).
- Run history stores stdout/stderr truncated to 20 KB and is kept to the last 100 entries per user; saved account projects limited to 50 per user, 20 files, 300 KB JSON.
- **Limit:** the token is kept in browser `localStorage` (`uncode-token`), which is readable by any script running on the same origin. Acceptable for a local single-user tool without third-party scripts; not a multi-user design.
- **Limit:** local projects (`/projects/*`), execution (`/run`, `/compile`), debug, terminal, shell, LSP and compiler checks are **not** authenticated or associated with an account. They operate on the single local project store (`uncode.db` / `UNCODE_DB`). There is no per-user isolation of local projects or processes.

## 7. Filesystem, path validation and process hygiene

- **Path policy** (`runner/paths.ts`): project paths are relative POSIX paths; every segment must match `[A-Za-z_][\w-]{0,40}`, at most 5 segments (4 folders + file, or 5 folders for directories), extension whitelist `.c .h .cpp .hpp .py .java .js .txt`, max length 100, Windows reserved device names rejected. Because a segment must start with a letter or underscore, `.`, `..`, leading `-` (option injection), drive letters (`C:`), backslashes and NUL cannot appear. The same validator runs in the web client, the runner `validate()` and `store.ts goodFiles()`, and the runner never trusts the client copy. Tested by `projects.test.ts` "paths cannot escape the workspace", "create validates names, languages and file maps", `server.test.ts` (traversal `../a.py`, `../escape.py` → `400`), and the web tests.
- **Per-job temp directories**: each run/debug/terminal/toolchain probe gets a fresh `mkdtemp(join(tmpdir(), 'uncode-…'))`, files are written inside it after path validation, and it is deleted in `finally` after the container exits. A run container only sees its own `/w` (read-only during execution). `sandbox.test.ts` "separate runs cannot see each other's temporary files" and "containers and temp directories are cleaned up after every outcome" (timeout, compile error, stop, success) prove this.
- **Project shell workspace is a private copy**: `shell.ts` copies the saved project into `uncode-sh-*`, mounts it read-write at `/w`, and deletes it when the session ends; edits made in the shell are never written back to the saved project (`shell.test.ts` "the workspace is a private copy: shell edits never touch the saved project"). The shell container gets only two bind mounts: the project copy and the read-only `ptybroker.py` helper; `/` is read-only, `/tmp` is a 64 MB tmpfs, `HOME=/tmp`.
- **Read-only root filesystem** for all roles; writes to `/etc`, `/opt` and (during run) `/w` fail with `EROFS` (`sandbox.test.ts` "root filesystem and /w are read-only while running"). Only the compile stage mounts `/w` read-write, so a compiler can write `a.out`/`.class` files; the run stage then mounts the same directory read-only.
- **Orphan cleanup / crash recovery**: on startup the runner removes any container labelled `uncode.role=*` left behind by a killed runner, and sweeps `uncode-dbg-*`, `uncode-term-*`, `uncode-lsp-*`, `uncode-sh-*` temp directories older than 1 hour (`server.ts sweepOrphans`). Tested by `recovery.test.ts` (orphan containers removed while projects survive; stale dirs swept, fresh kept).
- **No host credentials exposed**: no role mounts the home directory, `.ssh`, `.docker`, environment files or the Docker socket. The project shell prints `whoami` = `nobody`, `id` = `uid=65534`, and has no `sudo`/`ssh` (`shell.test.ts` isolation test). Host toolchains are never used; the compiler manager only reports what is inside the image.

## 8. Command construction and injection analysis

| Surface | How commands are built | Injection analysis |
| --- | --- | --- |
| `/run`, `/compile` | `docker run … uncode-worker timeout -s KILL N <argv…>` — arguments are passed as an **argv array** to `spawn('docker', …)` with no host shell. Compiler flags come from the per-language whitelist in `languages.ts` (`checkOptions`), source names from `goodPath`. | No host shell; no metacharacters can enter an argument because paths reject them and options are whitelisted values (`-std=c11`, `-O2`, `-Wall`). |
| Debug (`debug.ts`) | `sh -c "<fixed command with validated paths>"` **inside the container**; the command is built from fixed templates, validated paths and whitelisted warning/standard flags. Breakpoints, conditions, watches and commands are sent as JSON lines over stdin to the driver (`gdbdrv.py`, `pydbg.py`, `jsdbg.mjs`, `JavaDbg.java`), not interpolated into shell text (JDI uses URL-encoded fields on stdin). | Shell is only the container's `sh`; interpolated values (`entry`, source names, `mainClass`) pass `goodPath` (`[A-Za-z_][\w-]`, single extension). Watchpoint requests are rejected for non-GDB languages. |
| Program console (`terminal.ts`) | Same pattern: `sh -c` in the container with fixed templates + validated `entry`/source names; stdin is attached as a pipe (`-i`), not typed into a shell. | Validated as above; `validate()` runs before spawn. |
| Project shell (`shell.ts`) | Real bash inside the container through `ptybroker.py`; the host sends JSON frames (`{"t":"in","d":"…"}`) over stdin and never runs user text on the host. | User text only reaches the container PTY. Input cap 64 KB per chunk, 1 MB per session. |
| Language servers (`lsp.ts`) | Fixed server command per language; JSON-RPC over stdio with `Content-Length` framing; methods restricted by a whitelist (`REQUEST_CAPS`); unknown methods → `400`. | No shell on the host; container has no network. |
| Compiler manager (`toolchains.ts`) | Fixed `DETECT_SCRIPT` constant run with `sh -c` in a read-only container; probes use fixed argv arrays with resolved absolute paths. | No user input in the script. |
| Project files (`store.ts`, `projects.ts`) | Written to the SQLite DB and to per-job temp dirs after `goodPath`; never executed on the host. | Path validation as in section 7. |

## 9. Container escape exposure

- Containers run as `nobody` (65534), with `--cap-drop=ALL`, `--security-opt=no-new-privileges` (confirmed `NoNewPrivs: 1` and `CapEff/CapBnd = 0` from inside), read-only rootfs, no host network, no Docker socket, no host bind mounts other than the per-job temp dir / project copy / read-only driver scripts, and Docker's default seccomp profile (the flag is not changed).
- Image pull policy is `--pull=never` everywhere, so jobs run exactly the locally built `uncode-worker` image and cannot trigger registry pulls.
- **Not verified:** a real kernel/container-runtime escape exploit was not attempted (this is a defensive audit; no exploitation tooling was run). User-namespace remapping, gVisor/Kata isolation and a custom seccomp profile were not tested on this host. A compromised Docker daemon or host kernel is outside this threat model.

## 10. Web application security

- React/Next.js escapes all rendered project content; the only `dangerouslySetInnerHTML` is a static theme bootstrap script (`web/app/layout.tsx`) containing no user input. No `eval`, `new Function` or `innerHTML` with project data was found in `web/app`.
- Code execution requests are same-origin (`/api/*` rewrite to `127.0.0.1:4000`); project file names are re-validated by the runner, so bypassing the browser validator does not bypass the server.
- Monaco runs in the page; no remote content or third-party scripts are loaded (no external CDN links in `web/app`).
- **Limit:** no Content-Security-Policy header is configured; the production Next.js server serves the default headers.

## 11. Dependency and image vulnerability scanning (honest status)

| Check | Command | Result | Status |
| --- | --- | --- | --- |
| npm production dependencies (web) | `cd web && npm audit --omit=dev` | `found 0 vulnerabilities`, exit 0 (2026-12-28) | `VERIFIED` (0 known advisories at time of run) |
| Runner dependencies | `runner/package.json` declares no `dependencies`; Node 24 native TypeScript | Nothing to audit | `VERIFIED` (no third-party packages) |
| Worker image CVE scan (Trivy) | `which trivy` | `which: no trivy in (…)` — Trivy is not installed on this host | `BLOCKED` — not installed, not run |
| Worker image CVE scan (Docker Scout) | `docker scout quickview uncode-worker:latest` (Docker Scout v1.27.0) | exit 1: `Log in with your Docker ID or email address to use docker scout.` | `BLOCKED` — requires Docker Hub login (credentials the user has not provided) |

**The image vulnerability scan is NOT complete and the image is NOT claimed to be clean.** It contains Ubuntu 26.04 packages and upstream toolchain archives (OpenJDK 25, JDT LS, TypeScript language server, clangd) that were not scanned by any CVE database in this session. Installing Trivy or logging in to Docker Scout requires user action (see Section 13). The remaining limitation is documented in `V3_6_COMPLETION_REPORT.md`.

## 12. Security test evidence map

| Control | Test(s) | Latest result |
| --- | --- | --- |
| Non-root, no caps, NoNewPrivs, cgroup values, no Docker socket | `sandbox.test.ts` | 16 / 16 passed (59.8 s) |
| Run/debug container flags via `docker inspect` | `sandbox.test.ts` | passed |
| Network disabled | `sandbox.test.ts`, `shell.test.ts` | passed |
| Read-only rootfs and `/w` | `sandbox.test.ts`, `shell.test.ts` | passed |
| Memory, pids, fsize, tmpfs limits | `sandbox.test.ts` | passed |
| CPU quota stress + uncapped control (V3.6) | `sandbox.test.ts` (2 tests) | passed (7.32 s, 11.97 s) |
| Temp dir and container cleanup | `sandbox.test.ts`, `shell.test.ts`, `lsp.test.ts`, `recovery.test.ts` | passed |
| Crash recovery sweep | `recovery.test.ts` | passed |
| Project shell isolation and private workspace copy | `shell.test.ts` | passed (14 tests, isolated run — see final suite log) |
| Shell limits (sessions, timeouts, output, input) | `shell.test.ts` | passed |
| Language server sandbox flags, session cap, LRU, hard lifetime | `lsp.test.ts` | passed (isolated run — see final suite log) |
| Path traversal / option injection | `projects.test.ts`, `server.test.ts`, `paths` corpus in web tests | passed |
| Request validation, body size, queue overflow | `server.test.ts`, `runner.test.ts` | passed (10 / 10 in 54.0 s) |
| Account auth, token hashing, timing-safe compare, login throttle | `server.test.ts`, `store.test.ts` | passed |
| Compiler manager: no silent installs, missing-tool reporting, probe failures | `toolchains.test.ts` | 3 / 3 passed (17.4 s) |

The complete final list of runner tests and browser checks is in `V3_6_COMPLETION_REPORT.md` (Stages H–J).

## 13. Known limitations and what is NOT verified

1. **Not safe for public multi-user hosting.** Loopback only, no TLS, no auth on `/run`, `/compile`, `/debug/*`, `/term/*`, `/shell/*`, `/lsp/*`, `/projects/*`, `/compilers`; any local process can call them. Single-user only.
2. **Image CVE scan is BLOCKED** (Trivy not installed; Docker Scout needs a Docker Hub login). No claim is made that the image has no known vulnerabilities.
3. **No kernel-level isolation beyond Docker defaults**: default seccomp profile, no user-namespace remapping verified, no gVisor/Kata, no custom AppArmor/SELinux profile. Escapes via Docker/kernel 0-days are not addressed.
4. **Docker daemon is trusted.** A compromised Docker Desktop/daemon has full host access.
5. **No custom Content-Security-Policy** or security headers beyond Next.js defaults.
6. **Account token in `localStorage`** (XSS-readable) and local projects have no ownership model — the account feature only guards `/account/*` saved projects and run history.
7. **Windows host**: containers run in Docker Desktop's Linux VM; host filesystem protections rely on Docker's bind-mount semantics for the temp directories created under `%TEMP%`.
8. **Rate limiting** exists only for account login (5 failures / 5 min). `/run`, `/projects/*`, `/debug/*`, `/shell/*` have concurrency caps but no per-client rate limiting — acceptable only because the client is the single local user.
9. **`npm audit` is a point-in-time advisory check** (2026-12-28) and covers only production JS dependencies; it says nothing about the worker image's OS packages or toolchains.
10. Compiler manager probes and `/compilers` run containers through the same runner process; `/compilers` is not queued against the run concurrency cap, so a local caller could run it concurrently with jobs (each probe container still has its own limits).

## 14. Reproduction

```bash
# CPU stress evidence (capped application runs + uncapped control containers)
node "$TEMP/uncode-e2e/v36-cpu-stress.mjs" both

# Isolated sandbox security tests (includes both CPU stress tests)
cd uncode/runner && node --test --test-concurrency=1 sandbox.test.ts

# Compiler manager tests (real Docker probes)
cd uncode/runner && node --test --test-concurrency=1 toolchains.test.ts

# HTTP endpoint tests (includes 17 compiled/debugged/LSP checks)
cd uncode/runner && node --test --test-concurrency=1 server.test.ts

# Dependency audits
cd uncode/web && npm audit --omit=dev
docker scout quickview uncode-worker:latest   # currently fails: login required
```

To unblock the image CVE scan the user can either (a) install Trivy (`winget install AquaSecurity.Trivy` — installing system software requires the user's permission and was not done), then run `trivy image uncode-worker:latest`, or (b) run `docker login` with a Docker ID and then `docker scout cves uncode-worker:latest`. Neither action was performed automatically.
