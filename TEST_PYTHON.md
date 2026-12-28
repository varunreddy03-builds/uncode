# Python debugger (bdb)
Driver run directly on Python 3.12, outside Docker: recursion, breakpoints, step into, step out, loop with two breakpoints, uncaught exception.
Not run: debug.test.ts in Docker, pause, variables/watch contents, UI.
Unsupported: threads, stepping into library code, editing values, conditional breakpoints.
Watches use the top frame and may have side effects. After an uncaught exception you can inspect, not resume.
