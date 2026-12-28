# V3 test report: V3 is NOT complete
## Run (Node 22.24, no Docker)
- runner/store.test.ts: 5 passed, 0 failed (project ownership, auth and lockout, history and account deletion, traversal and language validation, output comparison).
- server.ts starts and /health returns ok. server.ts and runner.test.ts pass syntax check.
## Not run
- Execution in every language (runner.test.ts), C and Python debug sessions, resource limits, network isolation, concurrency and queue.
- Web build and all UI pages.
## Support status
C, C++, Python, Java, JavaScript: implemented, unverified. TypeScript, C#, Go, Rust, PHP, Ruby, SQL: not implemented.
## Not implemented
Folders, project templates, streaming and interactive terminal, multiple terminals, large-file tuning, Java debugging,
per-language error parsers, separate backend/database/storage, deployment Dockerfiles and config, full security audit.
## Security limits
Local use only: no HTTPS or registration rate limit, the login token is in localStorage, and the server controls Docker.
## Configuration
UNCODE_DB: SQLite file path (default uncode.db, in the directory the server starts from).
