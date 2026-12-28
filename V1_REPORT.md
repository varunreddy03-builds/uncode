# V1 completion report
Status: NOT ACCEPTED. No tests or builds have been run yet.

Implemented: Docker-isolated C, Python and Java execution, stdin, stop, limits, editor, compiler page, tests.
Acceptance: `npm test` in runner passes; `npm run build` in web passes; manual check of Run, Stop, Upload and Save.

Open items
- Compiler detection covers the worker image only, not host compilers.
- "Missing compiler" is tested as a missing worker image.
- No accounts or rate limiting: do not expose to the internet.
- The runner controls Docker, so run it on a dedicated machine for any shared use.

V2 debugging can be added as another mode in runner/runner.ts.
