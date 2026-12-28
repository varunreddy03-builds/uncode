# V3.3 completion report: NOT COMPLETE
| Item | Status |
|---|---|
| Dependencies installed on the user's computer | none |
| Docker image build | not run |
| Actual Docker execution and debugger tests | not run |
| C, C++, Python, Java, JavaScript execution | TESTED on host stand-in only |
| Python and Java debuggers | TESTED on host stand-in only (now includes Java step into/over) |
| C debugger | FAILED here (2 tests, GDB missing) |
| Debug process limits: C/Python 64, Java 128 | CONFIGURED; Java used about 34 JVM threads on the host; not tested under Docker |
| Execution process limit 64 | CONFIGURED, not tested |
| Other isolation and resource limits | CONFIGURED, not tested |
| start.ps1, start.sh, setup.ps1 checks | IMPLEMENTED, not run |
| Frontend production build | not run |
Test totals: 37, 35 passed, 2 failed. Host: Node 22.24, OpenJDK 21.0.13.1, Python 3.12.3.
The setup scripts do not yet test network, memory, CPU or filesystem isolation.
