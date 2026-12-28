# V3.2 completion report: NOT COMPLETE
1. Installed on the user's machine: nothing (no access).
2. Test host versions: Node 22.24, OpenJDK 21.0.13.1, Python 3.12.3; gcc and g++ present.
3. Debuggers: JDI (OpenJDK 21), Python bdb. GDB missing.
4. Docker image: NOT VERIFIED (not built).
5. Execution: C, C++, Python, Java, JavaScript TESTED with a test-only Docker stand-in (no isolation).
6. Debuggers: Java and Python TESTED with the stand-in. C FAILED (2 tests, no GDB).
7. Frontend production build: NOT RUN.
8. Security: isolation CONFIGURED, not TESTED. Debug containers now allow 256 processes (for two JVMs).
9. Totals: 36 tests, 34 passed, 2 failed.
10. Java limits: no Pause, no packages, watches are names/fields/array indexes only, collections show internal fields,
    only uncaught exceptions stop, no resume into a caught handler after an uncaught exception.
The runner controls Docker: keep it local and single-user.
